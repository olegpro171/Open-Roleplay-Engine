import { useNumberDraft } from '../../ui/controls/NumberInput';
import { sameDraftValue } from '../../ui/editors/same-draft-value';
import { RecordEditorForm, type RecordEditorProps } from './RecordEditorForm';
import { PromptEditor, type PromptEditorTab } from './presets/PromptEditor';
import { t, useLocale } from '../../localization/localization';
import { SpeechColorSelector } from './characters/SpeechColorSelector';
import type { ChatPreviewAppearance } from '../../ui/text/ChatTextPreview';
import { useId, useMemo, useState } from 'react';
import type { Connection } from '../../../shared/contracts';
import type { DraftOf } from './library-draft';
import type { Saved, LibraryPersona } from '../../../shared/library';
import { ContextPresetFields } from './presets/ContextPresetFields';
import { EditorNameField, EstimatedEditorTextarea } from '../../ui/editors/LibraryEditorFields';
import { EditorTokenEstimates } from '../../ui/editors/EditorTokenEstimate';

type EditorKind = 'contexts' | 'prompts' | 'personas';
type Props = RecordEditorProps<EditorKind> & {
  connections: Pick<Saved<Connection>, 'id' | 'name' | 'model'>[];
  appearance: ChatPreviewAppearance;
};

function initialDraft({ kind, id, revision, data, returnTo }: Props['initial']): DraftOf<EditorKind> {
  switch (kind) {
    case 'personas': return { kind, id, revision, data, returnTo };
    case 'prompts': return { kind, id, revision, data };
    case 'contexts': return { kind, id, revision, data };
  }
}

function comparableLibraryFields({ kind, data }: Props['initial']) {
  if (kind === 'personas') return { ...data, titleComment: data.titleComment ?? '', speechColor: data.speechColor ?? null };
  return data;
}

export function LibraryEditor(props: Props) {
  useLocale();
  const { initial, recovered, connections, appearance, busy } = props;
  const [fields, setFields] = useState(() => recovered ?? initialDraft(initial));
  const numberDraft = useNumberDraft(recovered?.numbers);
  const [promptTab, setPromptTab] = useState<PromptEditorTab>(initial.view?.kind === 'prompts' ? initial.view.tab : 'main');
  const draft = useMemo(() => ({ ...fields, numbers: numberDraft.values }), [fields, numberDraft.values]);
  const dirty = useMemo(() => fields.data !== initial.data && !sameDraftValue(
    comparableLibraryFields(fields), comparableLibraryFields(initial),
  ), [fields, initial]) || numberDraft.dirty;

  return <RecordEditorForm editor={props} draft={draft} dirty={dirty} numberDraft={numberDraft}
    view={fields.kind === 'prompts' ? { kind: 'prompts', tab: promptTab } : undefined}>
    {fields.kind === 'contexts' && <ContextPresetFields value={fields.data} change={data => setFields({ ...fields, data })} connections={connections} />}
    {fields.kind === 'prompts' && <PromptEditor value={fields.data} change={data => setFields({ ...fields, data })} activeTab={promptTab} setActiveTab={setPromptTab} />}
    {fields.kind === 'personas' && <PersonaFields persona={fields.data} setData={data => setFields({ ...fields, data })} appearance={appearance} busy={busy} />}
  </RecordEditorForm>;
}

function PersonaFields({ persona, setData, appearance, busy }: {
  persona: LibraryPersona; setData: (value: LibraryPersona) => void; appearance: ChatPreviewAppearance; busy: boolean;
}) {
  const titleHelp = useId();
  return <EditorTokenEstimates>
    <div className="library-editor-identity">
      <EditorNameField estimateTokens value={persona.name} change={name => setData({ ...persona, name })}
        help={t('libraries.persona_name_help', { user: '{{user}}' })} />
      <label>{t('character_editor.title_comment')}
        <input aria-label={t('character_editor.title_comment')} aria-describedby={titleHelp}
          maxLength={200} value={persona.titleComment ?? ''} onChange={event => setData({ ...persona, titleComment: event.target.value })} />
        <small id={titleHelp}>{t('libraries.an_optional_label_useful_for_distinguishing_between')}</small>
      </label>
    </div>
    <EstimatedEditorTextarea className="persona-description" label={t('libraries.persona_description')} help={t('libraries.persona_description_help')}
      maxLength={100_000} value={persona.description} onChange={event => setData({ ...persona, description: event.target.value })} />
    <SpeechColorSelector speaker="persona" appearance={appearance} value={persona.speechColor}
      change={speechColor => setData({ ...persona, speechColor })} disabled={busy} />
  </EditorTokenEstimates>;
}
