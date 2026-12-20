import { applyTheme, initialTheme } from './styles/theme';
import { LocalizationStartup } from './localization/localization';
import React from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './app/App';
import { RequiredFieldPrompts } from './ui/dialogs/RequiredFieldPrompt';
import { ConfirmationProvider } from './ui/dialogs/Confirmation';
import { trackPopupInput } from './platform/input/popup-input';
import { trackPressedControls } from './platform/input/pressed-controls';
import { trackTextUndo } from './platform/input/text-undo';

applyTheme(initialTheme());
trackPopupInput();
trackPressedControls();
trackTextUndo();

createRoot(document.getElementById('root')!).render(<React.StrictMode><LocalizationStartup /><RequiredFieldPrompts><ConfirmationProvider><App /></ConfirmationProvider></RequiredFieldPrompts></React.StrictMode>);
