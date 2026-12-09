import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

export const filmDesignGuide = readFileSync(new URL('../design/crew-film.md', import.meta.url), 'utf8');
export const filmDesignRevision = createHash('sha256').update(filmDesignGuide).digest('hex');
export const filmInstructions = `${filmDesignGuide}

append_film 输出约定：输出一个完整工具调用。design 首段填写，续段填 null。elements 只添加新对象，先写父 group 再写子元素，x/y 相对 parent。group 关联 member 或 null；rect/ellipse 可使用圆角、描边；path 自由绘制；text 左上角定位，width 换行，weight 控制字重。
新顶层或加入旧 group 的元素默认 opacity=0，需动画入场；新 group 内的子元素初始可见。组装成整体的对象尽量一起移动。tracks 格式 {target,property,ease,keys:[[秒,值],...]}，property 为 x/y/scale/rotation/opacity/draw。每个 target/property 全段只能出现一条轨道，所有动作合并在该轨道里。0 秒由系统继承，只输出大于 0 的目标关键帧。camera 为全场镜头。每轨 2–4 个目标点，充分复用已有对象，每段总输出争取 1400–2200 tokens，避免重复静态字段和不必要的关键帧，duration<=8，keys<=duration。
cue 按 seq 递增，用 1–4 个动作时刻对应真实事件，最后包含输入最新 seq。真实成员的 id 和姓名沿用 members，隐藏的作者保持幕后。`;
