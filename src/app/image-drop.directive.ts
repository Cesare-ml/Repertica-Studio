import { Directive, ElementRef, EventEmitter, HostBinding, Input, NgZone, OnDestroy, OnInit, Output } from '@angular/core';
import { isTauri } from '@tauri-apps/api/core';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import type { UnlistenFn } from '@tauri-apps/api/event';
import { validateDrop } from './drop-validation';

/** Native Tauri drops provide real file paths, which the desktop import commands require. */
@Directive({ selector: '[rpImageDrop]', standalone: true })
export class ImageDropDirective implements OnInit, OnDestroy {
  @Output() readonly imageDrop = new EventEmitter<string[]>();
  @Output() readonly imageDropError = new EventEmitter<string>();
  @Input() dropMultiple = false;
  @Input() dropDisabled = false;
  @Input() dropExtensions: readonly string[] | null = ['jpg', 'jpeg', 'png', 'webp'];
  @HostBinding('class.image-drop-active') active = false;
  private unlisten?: UnlistenFn;
  private destroyed = false;
  constructor(private readonly element: ElementRef<HTMLElement>, private readonly zone: NgZone) {}
  async ngOnInit(): Promise<void> {
    if (!isTauri()) return;
    const unlisten = await getCurrentWebview().onDragDropEvent(event => {
      const payload = event.payload;
      const hit = !this.dropDisabled && payload.type !== 'leave' && document.elementFromPoint(
        payload.position.x / window.devicePixelRatio, payload.position.y / window.devicePixelRatio
      )?.closest('[rpImageDrop]') === this.element.nativeElement;
      this.zone.run(() => {
        this.active = !!hit && payload.type !== 'drop';
        if (hit && payload.type === 'drop' && payload.paths.length) {
          const error = validateDrop(payload.paths, this.dropMultiple, this.dropExtensions);
          if (error) this.imageDropError.emit(error); else this.imageDrop.emit(payload.paths);
        }
      });
    });
    if (this.destroyed) unlisten(); else this.unlisten = unlisten;
  }
  ngOnDestroy(): void { this.destroyed = true; this.unlisten?.(); }
}
