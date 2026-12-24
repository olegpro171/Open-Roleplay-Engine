import { portableDownloadFilename } from '../../../shared/downloads';
import type { ExchangeReview, LibraryKind } from '../../../shared/library';
import { formatMessage, message as msg } from '../../localization/localization';
import { api } from '../../platform/api';
import { downloadJsonText } from '../../platform/downloads';
import { useConfirmation } from '../../ui/dialogs/Confirmation';
import type { RunCommand } from '../../workspace/sync/useWorkspaceCommands';

export function useLibraryExport(section: LibraryKind, run: RunCommand) {
  const confirm = useConfirmation(section);
  return (item: { id: string; name: string }) => run(async () => {
    const path = `/library/${section}/${encodeURIComponent(item.id)}/export`;
    if (section !== 'characters' && section !== 'lorebooks') {
      downloadJsonText(JSON.stringify(await api(path), null, 2), `${item.name.replace(/[^a-z0-9_-]/gi, '_')}.json`, 1000);
      return;
    }
    const review = await api<ExchangeReview>(path + '?review=true');
    // Compact output matches the byte count reviewed by the server. Keep the
    // exact snapshot even if a linked book changes while the dialog is open.
    const save = () => downloadJsonText(JSON.stringify(review.value), portableDownloadFilename(item.name, '.json'), 1000);
    if (!review.diagnostics.length) return save();
    const card = review.format === 'chara_card_v2';
    confirm({
      tone: 'warning', title: msg(card ? 'exchange.card' : 'exchange.book'),
      message: msg(card ? 'exchange.cardDescription' : 'exchange.bookDescription'),
      details: <ul className="warning-messages">{review.diagnostics.map(item =>
        <li key={item.code}>{formatMessage(item.localized ?? item.message)}</li>)}</ul>,
      actionLabel: msg('exchange.download'), onConfirm: save,
    });
  });
}
