import { characterFields, markers, singlePromptMarkers, type PromptBlock } from '../../../../shared/library';

export type Marker = typeof markers[number];
export type MarkerPlacement = {
  block: Extract<PromptBlock, { kind: 'marker' }>;
  position: number;
};
export type MarkerSource = {
  marker: Marker;
  placements: MarkerPlacement[];
  covered: boolean;
};

export function promptMarkerSources(blocks: readonly PromptBlock[]): MarkerSource[] {
  const placements = blocks.flatMap((block, index) => block.kind === 'marker' ? [{ block, position: index + 1 }] : []);
  return markers.map(marker => {
    const matches = placements.filter(({ block }) => block.marker === marker || (
      block.marker === 'character' && (block.fields ?? characterFields).some(field => field === marker)
    ));
    return { marker, placements: matches, covered: matches.some(({ block }) => block.enabled) };
  });
}

export function markerOccupied(source: MarkerSource) {
  return singlePromptMarkers.has(source.marker) && source.covered;
}

export function canAddMarker(source: MarkerSource) {
  return !source.placements.length || !singlePromptMarkers.has(source.marker);
}

export function otherActivePlacements(sources: MarkerSource[], block: PromptBlock): MarkerPlacement[] {
  if (block.kind !== 'marker' || !singlePromptMarkers.has(block.marker)) return [];
  return sources.find(source => source.marker === block.marker)?.placements.filter(
    placement => placement.block.enabled && placement.block.id !== block.id
  ) ?? [];
}
