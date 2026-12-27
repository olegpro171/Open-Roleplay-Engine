import { Component, type DragEvent, type ReactNode, type RefObject } from 'react';
import type { StorySnapshot } from '../../../../shared/transcript';

type Props = {
  label: string;
  snapshot: StorySnapshot;
  editing: boolean;
  regenerationId: string | null;
  transcript: RefObject<HTMLDivElement | null>;
  keyboardViewportHeight: number | undefined;
  captureScroll: () => void;
  restoreScroll: () => void;
  children: ReactNode;
};

type ScrollUpdate = { restore: boolean; alignRegeneration?: boolean };

// A file dropped beside a message or over the composer must not navigate
// away from the open Story and discard the writer's work.
function preventFileNavigation(event: DragEvent) {
  if (!event.defaultPrevented && event.dataTransfer.types.includes('Files')) {
    event.preventDefault();
    event.dataTransfer.dropEffect = 'none';
  }
}

export class TranscriptScrollBoundary extends Component<Props, object, ScrollUpdate> {
  getSnapshotBeforeUpdate(previous: Props) {
    const changed = previous.snapshot !== this.props.snapshot || previous.editing !== this.props.editing
      || previous.keyboardViewportHeight !== this.props.keyboardViewportHeight;
    // Composer swaps and keyboard resizing can clamp the scroller before the
    // footer padding catches up. Capture before mutation and restore after layout.
    const node = this.props.transcript.current;
    const chatChanged = previous.snapshot.id !== this.props.snapshot.id;
    const regenerationChanged = chatChanged || previous.regenerationId !== this.props.regenerationId;
    if (changed) this.props.captureScroll();
    if (!regenerationChanged || !node) return { restore: changed };
    const end = node.scrollHeight - node.clientHeight;
    // The preview can make an overflowing transcript suddenly shorter than the
    // viewport. Keep it aligned to the bottom only if the reader was there.
    const alignRegeneration = !chatChanged && Boolean(this.props.regenerationId)
      && end > 1 && end - node.scrollTop <= 1;
    return { restore: true, alignRegeneration };
  }

  componentDidUpdate(_previous: Props, _state: object, update: ScrollUpdate) {
    if (update.alignRegeneration !== undefined) {
      this.props.transcript.current?.toggleAttribute('data-align-regeneration', update.alignRegeneration);
    }
    if (update.restore) this.props.restoreScroll();
  }

  render() {
    return <section className="conversation" aria-label={this.props.label}
      onDragOver={preventFileNavigation} onDrop={preventFileNavigation}>{this.props.children}</section>;
  }
}
