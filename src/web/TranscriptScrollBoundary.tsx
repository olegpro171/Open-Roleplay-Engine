import { Component, type ReactNode } from 'react';
import type { StorySnapshot } from '../shared/transcript';

type Props = {
  label: string;
  snapshot: StorySnapshot;
  editing: boolean;
  keyboardViewportHeight: number | undefined;
  captureScroll: () => void;
  restoreScroll: () => void;
  children: ReactNode;
};

export class TranscriptScrollBoundary extends Component<Props, object, boolean> {
  getSnapshotBeforeUpdate(previous: Props) {
    const changed = previous.snapshot !== this.props.snapshot || previous.editing !== this.props.editing
      || previous.keyboardViewportHeight !== this.props.keyboardViewportHeight;
    // Composer swaps and keyboard resizing can clamp the scroller before the
    // footer padding catches up. Capture before mutation and restore after layout.
    if (changed) this.props.captureScroll();
    return changed;
  }

  componentDidUpdate(_previous: Props, _state: object, changed: boolean) {
    if (changed) this.props.restoreScroll();
  }

  render() {
    return <section className="conversation" aria-label={this.props.label}>{this.props.children}</section>;
  }
}
