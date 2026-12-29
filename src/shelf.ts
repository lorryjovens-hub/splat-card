/**
 * 3D 歌单架（借鉴 Mineradio 的 3D 歌单架）：环形旋转的封面卡片，
 * 拖动/滚轮旋转，点侧边选中、点中心播放（进入歌词舞台）。
 */
import type { MusicStyle } from './music';

export interface ShelfItem {
  id: string;
  title: string;
  subtitle: string;
  /** 封面图 URL（缩略图或 dataURL）；没有时用渐变色封面 */
  cover?: string;
  hue: number;
  style: MusicStyle;
  kind: 'style' | 'badge' | 'post';
  image?: string;
  prompt?: string;
}

export class Shelf3D {
  private el: HTMLElement;
  private items: ShelfItem[] = [];
  private rot = 0;
  private target = 0;
  private raf = 0;
  private dragging = false;
  private lastX = 0;
  private moved = 0;
  private selected = 0;
  private downIndex = -1;

  constructor(
    container: HTMLElement,
    private onSelect: (index: number, item: ShelfItem) => void,
    private onPlay: (item: ShelfItem) => void,
  ) {
    this.el = container;
    this.el.addEventListener('pointerdown', (e) => {
      this.dragging = true;
      this.lastX = e.clientX;
      this.moved = 0;
      this.downIndex = -1;
      const target = (e.target as HTMLElement | null)?.closest?.('.shelf-item') as HTMLElement | null;
      if (target) {
        const kids = Array.from(this.el.children);
        this.downIndex = kids.indexOf(target);
      }
      this.el.setPointerCapture(e.pointerId);
    });
    this.el.addEventListener('pointermove', (e) => {
      if (!this.dragging) return;
      const dx = e.clientX - this.lastX;
      this.lastX = e.clientX;
      this.moved += Math.abs(dx);
      this.target -= dx * 0.012;
    });
    const end = () => {
      if (!this.dragging) return;
      this.dragging = false;
      if (this.moved < 6) {
        if (this.downIndex >= 0) {
          if (this.downIndex === this.selected) {
            const it = this.items[this.downIndex];
            if (it) this.onPlay(it);
          } else {
            this.select(this.downIndex);
          }
        } else {
          this.target = Math.round(this.target);
          this.fireSelect();
        }
      }
      this.downIndex = -1;
    };
    this.el.addEventListener('pointerup', end);
    this.el.addEventListener('pointercancel', end);
    this.el.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.target += Math.sign(e.deltaY) * 0.35;
    }, { passive: false });
  }

  setItems(items: ShelfItem[]): void {
    this.items = items;
    this.selected = 0;
    this.rot = 0;
    this.target = 0;
    this.render();
    this.start();
    this.fireSelect();
  }

  get current(): ShelfItem | null {
    return this.items[this.selected] ?? null;
  }

  select(i: number): void {
    if (!this.items.length) return;
    const n = this.items.length;
    this.selected = ((i % n) + n) % n;
    this.target = this.selected;
    this.fireSelect();
  }

  private fireSelect(): void {
    const it = this.current;
    if (!it) return;
    this.onSelect(this.selected, it);
    // 高亮
    this.el.querySelectorAll<HTMLElement>('.shelf-item').forEach((node, i) => {
      node.classList.toggle('on', i === this.selected);
    });
  }

  private render(): void {
    this.el.innerHTML = '';
    for (const it of this.items) {
      const card = document.createElement('div');
      card.className = 'shelf-item';
      const cover = document.createElement('div');
      cover.className = 'shelf-cover';
      cover.style.background = `linear-gradient(145deg, hsl(${it.hue} 70% 52%), hsl(${(it.hue + 60) % 360} 72% 38%) 60%, #0b0d16)`;
      if (it.cover) {
        const img = document.createElement('img');
        img.src = it.cover;
        img.alt = it.title;
        img.loading = 'lazy';
        img.onerror = () => img.remove();
        cover.appendChild(img);
      }
      const t = document.createElement('div');
      t.className = 'shelf-item-title';
      t.textContent = it.title;
      const s = document.createElement('div');
      s.className = 'shelf-item-sub';
      s.textContent = it.subtitle;
      card.append(cover, t, s);
      this.el.appendChild(card);
    }
  }

  private start(): void {
    cancelAnimationFrame(this.raf);
    let last = performance.now();
    const loop = (now: number) => {
      this.raf = requestAnimationFrame(loop);
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      if (!this.dragging) this.target += dt * 0.16;
      this.rot += (this.target - this.rot) * Math.min(1, 0.12);
      const n = this.items.length || 1;
      const nodes = this.el.children;
      for (let i = 0; i < nodes.length; i++) {
        const node = nodes[i] as HTMLElement;
        // 环形角度：让每个封面均匀分布在圆环上
        const a = ((i - this.rot) / n) * Math.PI * 2;
        const x = Math.sin(a) * 250;
        const z = Math.cos(a) * 250;
        const front = (Math.cos(a) + 1) / 2; // 1 正面 0 背面
        const visible = Math.cos(a) > -0.35;
        node.style.display = visible ? '' : 'none';
        const scale = 0.62 + 0.38 * front;
        node.style.transform = `translate(-50%, -50%) translate3d(${x}px, ${Math.sin(a) * -14}px, ${z}px) rotateY(${-a * 0.55}rad) scale(${scale})`;
        node.style.opacity = String(Math.max(0, Math.min(1, 0.25 + front * 0.85)));
        node.style.zIndex = String(Math.round(front * 100));
        if (Math.abs(Math.sin(a)) > 0.9) node.style.pointerEvents = 'none';
        else node.style.pointerEvents = '';
      }
      // 选中项跟随旋转
      const center = ((Math.round(this.rot) % n) + n) % n;
      if (center !== this.selected) {
        this.selected = center;
        this.fireSelect();
      }
    };
    this.raf = requestAnimationFrame(loop);
  }

  stop(): void {
    cancelAnimationFrame(this.raf);
    this.raf = 0;
  }
}
