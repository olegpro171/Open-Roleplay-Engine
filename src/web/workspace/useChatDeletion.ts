import { deletionImpactSchema } from '../../shared/branches';
import type { ChatSummary } from '../../shared/library';
import { LocalizedError, message } from '../localization/localization';
import { api, datasetChanged } from '../platform/api';
import { useConfirmation, type ConfirmationCopy } from '../ui/dialogs/Confirmation';

type Target =
  | { kind: 'chat'; branch: ChatSummary; branches: ChatSummary[] }
  | { kind: 'branch'; branch: ChatSummary; name: string; deleted: () => Promise<void> };

function deletionCopy(target: Target, drafts: boolean): ConfirmationCopy {
  if (target.kind === 'branch') return {
    title: message('branches.delete_title'), actionLabel: message('branches.delete'),
    message: message(drafts ? 'branches.delete_with_drafts' : 'branches.delete_prompt', { name: target.name }),
  };
  const prompt = target.branches.length > 1
    ? drafts ? 'branches.delete_chat_with_drafts' : 'branches.delete_chat'
    : drafts ? 'libraries.delete_chat_with_drafts' : 'libraries.delete_and_all_its_turns_and_requests';
  return {
    title: message('libraries.delete_chat'), actionLabel: message('libraries.delete_chat_2'),
    message: message(prompt, { title: target.branch.title }),
  };
}

export function useChatDeletion(run: (action: () => Promise<void>) => Promise<boolean | void>, scope?: string) {
  const confirm = useConfirmation(scope);
  return async (target: Target) => {
    const { id, revision } = target.branch;
    const path = `/chats/${encodeURIComponent(id)}` + (target.kind === 'branch' ? '/branch' : '');
    const input = target.kind === 'branch' ? { revision }
      : { revision, branches: target.branches.map(({ id, revision }) => ({ id, revision })) };
    const focused = document.activeElement;
    let review: ReturnType<typeof deletionImpactSchema.parse> | undefined;
    const result = await run(async () => {
      const signal = AbortSignal.timeout(15_000);
      try {
        const response = deletionImpactSchema.safeParse(await api(path + '/deletion-impact', 'POST', input, signal));
        if (!response.success) throw new LocalizedError(message('app.the_request_failed'));
        review = response.data;
      } catch (error) {
        if (signal.aborted) throw new LocalizedError(message('app.refresh_timed_out'));
        throw error;
      }
    });
    if (result === false || !review || datasetChanged()) return;
    // Keep this exact snapshot through confirmation. A later autosave must
    // invalidate the decision, even if the visible branch list is unchanged.
    const { token, hasDrafts } = review;
    confirm({
      ...deletionCopy(target, hasDrafts), confirmOnEnter: true,
      returnFocus: focused instanceof HTMLElement ? focused : undefined,
      onConfirm: () => { void run(async () => {
        if (datasetChanged()) return;
        await api(path, 'DELETE', { ...input, token });
        if (target.kind === 'branch') await target.deleted();
      }); },
    });
  };
}
