"""Render the actual browser recordings with Chinese chapter captions.

Requires Pillow, FFmpeg, a CJK font, and successful capture-delivery recordings.
Raw recordings and credentials remain under .local; the MP4 and edit list are public.
"""
import hashlib
import json
import os
from pathlib import Path
import subprocess

from PIL import Image, ImageDraw, ImageFont

root = Path(__file__).resolve().parents[1]
os.chdir(root)
ffmpeg = os.environ.get('FFMPEG', '.local/ffmpeg')
font_path = os.environ.get('CJK_FONT', '.local/fonts/NotoSansCJK-Regular.ttc')
recordings = Path('.local/delivery-work/delivery-recordings')
temporary = Path('.local/video-edit')
temporary.mkdir(parents=True, exist_ok=True)
Path('delivery').mkdir(exist_ok=True)
evidence = Path('docs/evidence/delivery')
create = json.loads((evidence / 'create-validation.json').read_text())
iterate = json.loads((evidence / 'iterate-validation.json').read_text())
segments = []


def card(name, title, lines, screenshots=()):
    canvas = Image.new('RGB', (1440, 1080), '#101020')
    draw = ImageDraw.Draw(canvas)
    draw.rounded_rectangle((50, 50, 1390, 1030), 32, fill='#19182c', outline='#494261', width=2)
    draw.text((95, 92), 'ARCADEFORGE / 实际运行与交付', font=ImageFont.truetype(font_path, 24), fill='#b8a4f8')
    draw.text((95, 153), title, font=ImageFont.truetype(font_path, 48), fill='#f0edff')
    y = 245
    for line in lines:
        draw.text((95, y), line, font=ImageFont.truetype(font_path, 27), fill='#d2d1e3')
        y += 54
    for index, path in enumerate(screenshots):
        picture = Image.open(path).convert('RGB')
        picture.thumbnail((600, 375))
        canvas.paste(picture, (95 + index * 645, 540))
    path = temporary / (name + '.png')
    canvas.save(path)
    return path


def render(source, start, end, title, speed=1, still=False):
    index = len(segments)
    caption = temporary / f'{index:02d}.txt'
    caption.write_text(title)
    caption_image = Image.new('RGB', (1440, 80), '#101020')
    ImageDraw.Draw(caption_image).text((42, 22), title, font=ImageFont.truetype(font_path, 28), fill='#eeeaff')
    caption_png = temporary / f'{index:02d}-caption.png'
    caption_image.save(caption_png)
    output = temporary / f'{index:02d}.mp4'
    duration = (end - start) / speed
    source_options = ['-loop', '1', '-t', str(duration), '-i', str(source)] if still else ['-ss', str(start), '-t', str(end - start), '-i', str(source)]
    image_filter = 'scale=1440:1000:force_original_aspect_ratio=decrease,pad=1440:1000:(ow-iw)/2:(oh-ih)/2:color=0x101020,pad=1440:1080:0:80:color=0x101020'
    if still:
        image_filter = 'scale=1440:1080'
    filters = f'[0:v]setpts=(PTS-STARTPTS)/{speed},{image_filter}[main];[main][1:v]overlay=0:0:shortest=1,fps=25,format=yuv420p[out]'
    subprocess.run([ffmpeg, '-hide_banner', '-loglevel', 'error', '-y', *source_options, '-loop', '1', '-i', str(caption_png), '-an', '-filter_complex', filters, '-map', '[out]',
                    '-c:v', 'libx264', '-preset', 'fast', '-crf', '23', '-threads', '4', '-movflags', '+faststart', str(output)], check=True)
    segments.append({'file': output.name, 'source': source.name, 'sourceStartSeconds': start, 'sourceEndSeconds': end,
                     'speed': speed, 'durationSeconds': duration, 'caption': title, 'kind': 'evidence_card' if still else 'actual_browser_recording'})
    print(json.dumps({'clip': index, 'seconds': round(duration, 2), 'caption': title}, ensure_ascii=False), flush=True)


intro = card('intro', '从创意到可分享的游戏', [
    '图片与规则输入 → 真实 Agent 协作 → 试玩 → 发布 → 多轮迭代',
    '主站  arcade.liyinlong.me    游戏资源  games.liyinlong.me',
    'GitHub OAuth 已完成真实授权；三款种子游戏可匿名试玩。',
    '以下画面录自实际云端任务；生成加速段明确标注倍速。',
])
render(intro, 0, 8, '交付演示 / 真实 HTTPS 云端运行', still=True)

for phase in ['create', 'iterate']:
    metadata = json.loads((recordings / f'{phase}.json').read_text())
    assert metadata['completed'], f'{phase} recording did not complete'
    source = recordings / Path(metadata['videoPath']).name
    chapters = metadata['chapters']
    for index, chapter in enumerate(chapters):
        start = chapter['start']
        end = chapters[index + 1]['start'] if index + 1 < len(chapters) else metadata['duration']
        if phase == 'iterate' and index == 0:
            continue
        title = chapter['title']
        raw_duration = end - start
        speed = max(1, raw_duration / 38) if '真实模型' in title else max(1, raw_duration / 22)
        title = ('首次创作 / ' if phase == 'create' else '基于公开版本迭代 / ') + title.replace('（完整过程保留）', '')
        title += f' · {speed:.2f}× 实际录屏' if speed > 1.01 else ' · 实际录屏'
        render(source, start, end, title, speed)

live = json.loads(Path('docs/evidence/final-submission/live.json').read_text())['result']
render(Path(live['recording']['path']), 0, live['recording']['contentDurationMs'] / 1000 + 1,
       '分工协作 / 成员职责、成果交接与真实详情 · 实际云端录屏')

terminal = recordings / 'terminal-restart.webm'
render(terminal, 0, 25, '人工反馈复验 / 点击开始、Enter 重开、点击再试一次 · 实际录屏')

repair = card('repair', '真实检查与自动修复', [
    '明确故障注入：浏览器发现启动错误，Repairer 修改源码并复验。',
    '保留两轮截图、工具调用、repair.diff 与原始事件。',
    '常规真实任务也记录了运行异常、调整结果和玩法断言。',
    '截图与源码：docs/evidence/fault-injection/、gameplay/、broadcast/',
], ['docs/evidence/fault-injection/round-0-first.png', 'docs/evidence/fault-injection/round-1-after.png'])
render(repair, 0, 16, '自愈证据 / 明确标注的故障注入及实际 Repairer 修改', still=True)

outro = card('outro', '源码、复现与验收', [
    '仓库  github.com/lilong555/ArcadeForge',
    '交付入口  arcade.liyinlong.me/delivery/',
    f'首次生成 {create["modelCalls"]} 次模型请求；迭代 {iterate["modelCalls"]} 次；旧版摘要保持一致。',
    '22 项单测 / 17 项浏览器回归 / 9 项 Verifier / 20 项数据库检查',
    '全新检出、清洁数据卷启动、三示例导入及重启幂等已验证。',
    '人工确认：GitHub 登录成功；月壤温室鼠标与 Enter 重开通过。',
    '贡献、失败记录、Mock 标记与一周计划见最终提交说明。',
    'cp .env.example .env  →  填入配置  →  docker compose up --build -d --wait',
])
render(outro, 0, 22, '完整材料 / 可访问源码、实际证据与复现命令', still=True)

listing = temporary / 'concat.txt'
listing.write_text(''.join(f"file '{item['file']}'\n" for item in segments))
output = Path('delivery/arcadeforge-demo.mp4')
subprocess.run([ffmpeg, '-hide_banner', '-loglevel', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', str(listing),
                '-c', 'copy', '-movflags', '+faststart', str(output)], check=True)
duration = sum(item['durationSeconds'] for item in segments)
probe = subprocess.run([ffmpeg, '-v', 'error', '-nostats', '-progress', 'pipe:1', '-i', str(output), '-f', 'null', '-'], capture_output=True, text=True, check=True)
duration = int([line.split('=', 1)[1] for line in probe.stdout.splitlines() if line.startswith('out_time_us=')][-1]) / 1_000_000
assert duration <= 300, f'Video too long: {duration}'
report = {'url': 'https://arcade.liyinlong.me/delivery/arcadeforge-demo.mp4', 'durationSeconds': round(duration, 2),
          'bytes': output.stat().st_size, 'sha256': hashlib.sha256(output.read_bytes()).hexdigest(),
          'sources': {'createJob': create['jobId'], 'iterateJob': iterate['jobId'], 'collaborationJob': live['jobId']}, 'segments': segments}
(evidence / 'video.json').write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n')
print(json.dumps({k: report[k] for k in ['durationSeconds', 'bytes', 'sha256']}, ensure_ascii=False))
