import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { chromium } from 'playwright';
import type { FilmClip, FilmClipRecord, FilmReview, FilmReviewMember } from '@arcadeforge/contracts';

const webRequire = createRequire(new URL('../../web/package.json', import.meta.url));
// The production player and review browser share the same trusted renderer and GSAP.
export async function reviewFilm(clips: FilmClip[], sandbox: boolean, screenshot?: (png: Buffer) => Promise<void>, requiredMembers: FilmReviewMember[] = []): Promise<FilmReview> {
  const started = performance.now();
  const browser = await chromium.launch({ chromiumSandbox: sandbox, headless: true, timeout: 5000 });
  const timer = setTimeout(() => void browser.close(), 8000);
  try {
    const page = await browser.newPage({ viewport: { width: 1000, height: 700 }, serviceWorkers: 'block' });
    await page.route('**/*', route => route.abort());
    await page.setContent('<style>body{margin:0;font-family:system-ui,"Microsoft YaHei",sans-serif}#film{width:1000px;height:700px;overflow:hidden;background:#0b0c16}svg{width:1000px;height:700px}</style><div id="film"><div class="clip"><svg viewBox="0 0 1000 700"><g id="world"></g></svg></div></div>');
    await page.addScriptTag({ path: webRequire.resolve('gsap/dist/gsap.min.js') });
    await page.addScriptTag({ content: 'window.__timelines={};window.__hyperframes={registerRuntimeDataHandler:(_,fn)=>window.applyFilm=fn};' });
    await page.addScriptTag({ content: await readFile(new URL('../../web/src/crew-film-runtime.js', import.meta.url), 'utf8') });
    await page.addScriptTag({ content: await readFile(new URL('../../web/src/crew-film-inspect.js', import.meta.url), 'utf8') });
    let start = 0;
    const records: FilmClipRecord[] = clips.map((clip, index) => {
      const record = { id: index + 1, start, sourceSeq: clip.cues.at(-1)!.seq, clip }; start += clip.duration; return record;
    });
    const cast = new Map(clips.flatMap(clip => clip.elements.filter(element => element.member).map(element => [element.member!,
      requiredMembers.find(member => member.id === element.member) ?? { id: element.member!, name: element.member!, bornSeq: 0 }] as const)));
    const frames = [...new Set([0, ...[...cast.values()].map(member => member.bornSeq)])].sort((a, b) => a - b).map(seq => ({
      crew: Object.fromEntries([...cast.values()].filter(member => member.bornSeq <= seq).map(member => [member.id, { name: member.name }])),
      current: { seq, status: 'running', states: {} },
    }));
    await page.evaluate(payload => {
      (window as unknown as { applyFilm: (payload: unknown) => void }).applyFilm(payload);
    }, { jobId: 'visual-review', revision: 1, reducedMotion: false, clips: records, frames });
    await page.evaluate(() => document.fonts.ready);
    const last = records.at(-1)!, occurrences = new Map<string, { count: number; issue: FilmReview['issues'][number] }>();
    let largeSubject = false;
    const seen = new Map<string, number>();
    const times = [.18, .32, .48, .64, .82, .99].map(part => last.start + last.clip.duration * part);
    for (const at of times) {
      const sample = await page.evaluate(async time => {
        window.postMessage({ source: 'arcadeforge-clock', jobId: 'visual-review', time }, '*');
        await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
        return (window as unknown as { inspectCrewFilm: () => { issues: FilmReview['issues']; subjectLargeEnough: boolean;
          participants: Array<{ id: string; text: string }> } }).inspectCrewFilm();
      }, at);
      largeSubject ||= sample.subjectLargeEnough;
      for (const member of requiredMembers) {
        if (sample.participants.some(item => item.id === member.id && item.text.replace(/\s/g, '').includes(member.name.replace(/\s/g, ''))))
          seen.set(member.id, (seen.get(member.id) ?? 0) + 1);
      }
      for (const issue of sample.issues) {
        const key = `${issue.code}:${issue.ids.join(',')}`, existing = occurrences.get(key);
        occurrences.set(key, { count: (existing?.count ?? 0) + 1, issue: { ...issue, at: Math.round((at - last.start) * 100) / 100 } });
      }
    }
    // Transient overlaps in a handoff are allowed; persistent reading failures are repaired.
    const issues = [...occurrences.values()].filter(item => item.count >= 2).map(item => item.issue).slice(0, 12);
    if (!largeSubject) issues.push({ code: 'subject_too_small', ids: [], detail: '放大协作主体；成员与道具整体覆盖画面，至少宽400或高280' });
    for (const member of requiredMembers) if ((seen.get(member.id) ?? 0) < 2 && issues.length < 16) {
      issues.push({ code: 'participant_missing', ids: [member.id], detail: `清楚展示 ${member.name} 的角色、真实姓名和负责事项；关联 member，文字置于该 group 内，至少停留约一秒，并让 cue 到达其出现事件 ${member.bornSeq}` });
    }
    if (screenshot) await screenshot(await page.screenshot());
    return { passed: issues.length === 0, durationMs: Math.round(performance.now() - started), samples: times.length, issues };
  } finally { clearTimeout(timer); await browser.close(); }
}
