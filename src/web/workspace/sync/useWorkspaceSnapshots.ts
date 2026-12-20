import { useCallback, useRef, useState } from 'react';
import type { LibrarySnapshot } from '../../../shared/library';
import type { StorySnapshot } from '../../../shared/transcript';

// Commands and event callbacks must see an accepted snapshot immediately, even
// before the corresponding React update is committed.
export function useWorkspaceSnapshots() {
  const loadId = useRef(0);
  const [toolRefresh, setToolRefresh] = useState(0);
  const [library, setLibrary] = useState<LibrarySnapshot | null>(null);
  const libraryCache = useRef<LibrarySnapshot | null>(null);
  const [liveStory, setSnapshot] = useState<StorySnapshot | null>(null);
  const [loadingStoryPicture, setLoadingStoryPicture] = useState<{ requestedChat: string; hasPicture: boolean } | null>(null);
  const snapshotRef = useRef(liveStory);

  function acceptStory(story: StorySnapshot | null) {
    snapshotRef.current = story;
    setSnapshot(story);
  }
  function acceptLibrary(items: LibrarySnapshot) {
    libraryCache.current = items;
    setLibrary(items);
  }
  const invalidateSession = useCallback(() => {
    // Validate a resumed editor against a fresh Library after sign-in.
    if (libraryCache.current) {
      loadId.current++;
      libraryCache.current = null;
      setLibrary(null);
    }
    setLoadingStoryPicture(null);
  }, []);

  return {
    library, libraryCache, liveStory, snapshotRef, acceptLibrary, acceptStory, invalidateSession, loadId,
    loadingStoryPicture, setLoadingStoryPicture, toolRefresh, refreshTools: () => setToolRefresh(value => value + 1),
  };
}
