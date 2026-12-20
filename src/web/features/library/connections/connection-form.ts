import { chatGPTReasoningEfforts } from '../../../../shared/chatgpt';
import { message as msg } from '../../../localization/localization';
import { connectionSchema, saveSettingsSchema, type Connection, type ConnectionRecord } from '../../../../shared/contracts';
import { validationMessage } from '../../../../shared/localization-validation';
import { ConnectionFieldError, parseConnectionParameters, type ConnectionParameterDraft } from './connection-parameter-draft';

export const defaultConnection: Connection = { name: 'My Connection', endpoint: 'https://api.openai.com/v1', model: '', contextWindow: 128_000, maxOutputTokens: 8196, customParameters: {} };

export function connectionFromDraft(connection: ConnectionRecord, parameters: ConnectionParameterDraft, apiKey?: string): ConnectionRecord {
  if (!connection.model.trim()) throw new ConnectionFieldError(msg(connection.chatgptAccountId ? 'chatgpt_ui.model_required' : 'model_picker.required'), 'model');
  const customParameters = parseConnectionParameters(parameters);
  if (connection.chatgptAccountId && customParameters.reasoning_effort
    && !chatGPTReasoningEfforts(connection.model, connection.reasoningReport?.efforts).includes(customParameters.reasoning_effort)) {
    throw new ConnectionFieldError(msg('chatgpt.reasoning_unsupported'), 'reasoning_effort');
  }
  const fields = [
    ['name', connectionSchema.shape.name, connection.name],
    ['endpoint', connectionSchema.shape.endpoint, connection.endpoint],
    ['model', connectionSchema.shape.model, connection.model],
    ['apiKey', saveSettingsSchema.shape.apiKey, apiKey],
  ] as const;
  for (const [field, schema, value] of fields) {
    const parsed = schema.safeParse(value);
    if (!parsed.success) throw new ConnectionFieldError(validationMessage(parsed.error.issues[0]), field);
  }
  return { ...connection, model: connection.model.trim(), customParameters };
}
