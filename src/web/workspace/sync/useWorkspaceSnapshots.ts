import { StoryReadCoordinator, type PageRequest } from './story-read-coordinator';
import { useCallback, useRef, useState } from 'react';
import type { WorkspaceLibrary } from '../../../shared/library';
import type { StorySnapshot } from '../../../shared/transcript';

// Commands and event callbacks must see an accepted snapshot immediately, even
// before the corresponding React update is committed.
export function useWorkspaceSnapshots() {
  const [loadingPage, setLoadingPage] = useState<PageRequest | null>(null);
  const [reads] = useState(() => new StoryReadCoordinator(setLoadingPage));
  const [toolRefresh, setToolRefresh] = useState(0);
  const [library, setLibrary] = useState<WorkspaceLibrary | null>(null);
  const libraryCache = useRef<WorkspaceLibrary | null>(null);
  const [liveStory, setSnapshot] = useState<StorySnapshot | null>(null);
  const [loadingStoryPicture, setLoadingStoryPicture] = useState<{ requestedChat: string; hasPicture: boolean } | null>(null);
  const snapshotRef = useRef(liveStory);

  function acceptStory(story: StorySnapshot | null) {
    snapshotRef.current = story;
    setSnapshot(story);
  }
  function acceptLibrary(items: WorkspaceLibrary) {
    libraryCache.current = items;
    setLibrary(items);
  }
  const invalidateSession = useCallback(() => {
    // Validate a resumed editor against a fresh Library after sign-in.
    reads.retire();
    if (libraryCache.current) {
      libraryCache.current = null;
      setLibrary(null);
    }
    setLoadingStoryPicture(null);
  }, [reads]);

  return {
    library, libraryCache, liveStory, snapshotRef, acceptLibrary, acceptStory, invalidateSession, reads, loadingPage,
    loadingStoryPicture, setLoadingStoryPicture, toolRefresh, refreshTools: () => setToolRefresh(value => value + 1),
  };
}

export type WorkspaceSnapshots = ReturnType<typeof useWorkspaceSnapshots>;
