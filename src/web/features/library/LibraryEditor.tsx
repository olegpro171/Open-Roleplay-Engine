import { useNumberDraft } from '../../ui/controls/NumberInput';
import { sameDraftValue } from '../../ui/editors/same-draft-value';
import { RecordEditorForm, type RecordEditorProps } from './RecordEditorForm';
import { PromptEditor, type PromptEditorTab } from './presets/PromptEditor';
import { t, useLocale } from '../../localization/localization';
import { SpeechColorSelector } from './characters/SpeechColorSelector';
import type { ChatPreviewAppearance } from '../../ui/text/ChatTextPreview';
import { useId, useMemo, useState } from 'react';
import type { Connection } from '../../../shared/contracts';
import type { Saved } from '../../../shared/library';
import { ContextPresetFields } from './presets/ContextPresetFields';
import { EditorNameField, EstimatedEditorTextarea } from '../../ui/editors/LibraryEditorFields';
import { EditorTokenEstimates } from '../../ui/editors/EditorTokenEstimate';

type Props = RecordEditorProps<'contexts' | 'prompts' | 'personas'> & {
  connections: Saved<Connection>[];
  appearance: ChatPreviewAppearance;
};

function comparableLibraryFields(data: Props['initial']['data']) {
  if ('description' in data) return { ...data, titleComment: data.titleComment ?? '', speechColor: data.speechColor ?? null };
  return data;
}

export function LibraryEditor(props: Props) {
  useLocale();
  const { initial, recovered, connections, appearance, busy } = props;
  const titleHelp = useId();
  const [data, setData] = useState(recovered?.data ?? initial.data);
  const contextPreset = 'batchSize' in data ? data : undefined;
  const prompt = 'blocks' in data ? data : undefined;
  const persona = 'description' in data ? data : undefined;
  const numberDraft = useNumberDraft(recovered?.numbers);
  const [promptTab, setPromptTab] = useState<PromptEditorTab>(initial.view?.kind === 'prompts' ? initial.view.tab : 'main');
  const draft = useMemo<NonNullable<Props['recovered']>>(() => {
    const target = { id: initial.id, revision: initial.revision, numbers: numberDraft.values };
    if ('blocks' in data) return { ...target, kind: 'prompts', data };
    if ('batchSize' in data) return { ...target, kind: 'contexts', data };
    return { ...target, kind: 'personas', returnTo: initial.returnTo, data };
  }, [initial.id, initial.revision, initial.returnTo, data, numberDraft.values]);
  const dirty = useMemo(() => data !== initial.data && !sameDraftValue(
    comparableLibraryFields(data), comparableLibraryFields(initial.data),
  ), [data, initial.data]) || numberDraft.dirty;

  return <RecordEditorForm editor={props} draft={draft} dirty={dirty} numberDraft={numberDraft}
    view={prompt ? { kind: 'prompts', tab: promptTab } : undefined} prepare={() => ({ data })}>
    {contextPreset && <ContextPresetFields value={contextPreset} change={setData} connections={connections} />}
    {prompt && <PromptEditor value={prompt} change={setData} activeTab={promptTab} setActiveTab={setPromptTab} />}
    {persona && <EditorTokenEstimates>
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
    </EditorTokenEstimates>}
  </RecordEditorForm>;
}
