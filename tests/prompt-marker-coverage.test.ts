import { describe, expect, it } from 'vitest';
import { type PromptBlock } from '../src/shared/library';
import { canAddMarker, markerOccupied, promptMarkerSources, type Marker } from '../src/web/features/library/presets/prompt-marker-coverage';

function marker(id: string, marker: Marker, enabled = true): Extract<PromptBlock, { kind: 'marker' }> {
  return { kind: 'marker', id, marker, name: id, enabled, role: 'system' };
}

describe('editor marker coverage', () => {
  it('uses preset positions and combines selected fields with standalone placements', () => {
    const index = promptMarkerSources([
      { kind: 'text', id: 'plain', name: 'Summary', enabled: true, role: 'system', text: '' },
      { ...marker('Card', 'character'), fields: ['name', 'scenario'] },
      marker('Scene', 'scenario'),
      marker('Voice', 'personality', false),
      { ...marker('Unused', 'character', false), fields: ['personality'] },
      { ...marker('Empty', 'character'), fields: [] },
    ]);
    const source = (marker: Marker) => index.find(s => s.marker === marker)!;
    expect(source('scenario').placements.map(p => [p.position, p.block.id])).toEqual([[2, 'Card'], [3, 'Scene']]);
    expect(source('personality').placements.map(p => p.position)).toEqual([4, 5]);
    expect(index.filter(s => s.covered).map(s => s.marker)).toEqual(['character', 'name', 'scenario']);
    expect(source('summary').placements).toEqual([]);
  });

  it('treats omitted Character selections as all five fields and checks enabled singleton placements', () => {
    const index = promptMarkerSources([marker('Legacy', 'character'), marker('Old pins', 'pinned_messages', false),
      marker('Pins', 'pinned_messages'), marker('Card note', 'card_system_prompt', false)]);
    expect(index.filter(s => s.covered).map(s => s.marker)).toEqual([
      'character', 'name', 'description', 'personality', 'scenario', 'examples', 'pinned_messages',
    ]);
    expect(index.filter(markerOccupied).map(s => s.marker)).toEqual(['pinned_messages']);
    // Disabled singleton markers can be re-enabled in place. Repeated Character fields remain available.
    expect(index.filter(source => !canAddMarker(source)).map(s => s.marker)).toEqual(['pinned_messages', 'card_system_prompt']);
  });
});
