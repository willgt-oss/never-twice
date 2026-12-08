// The contract: the one API every adapter calls.
export { startFeature, applyChoice, endFeature, NO_CHOICE_MESSAGE, setupHelp, SETUP_LINE } from './feature.js';
export { startCommand, chooseCommand, endCommand, shareCommand, optinCommand, refreshCommand, setupCommand, overrideCommand } from './commands.js';
export { prepareCommand } from '../publish/index.js';
export { getCommand } from '../package/index.js';
export { showMain as receiptCommand } from '../receipt/cli.js';
export { applyOverride } from './override.js';
export { guardDecision, featureStatus, REMINDER, ENFORCE_REASON } from './guard.js';
export { readGuardMode, readGuardSetting, unsupportedLine, findProjectDir, MODES, DEFAULT_MODE, SETTINGS_FILE, GUARD_LOG } from './guardstate.js';
export { defaultDataDir, nowFrom } from './env.js';
export { pickEnv } from '../util/env.js';
export { personOnlyGate } from './person.js';
export { consumePersonNonce, issueNonce, commandFromPrompt, PERSON_COMMANDS, NONCE_REFUSAL, nonceFile } from '../choose/nonce.js';
export { checkBashCommand, normalize, DENY_REASON } from '../choose/guard.js';
export { checkToolCall, isProtectedPath, bashWritesProtected, PATH_DENY_REASON } from '../choose/pathguard.js';
export { listAiExposedActions, frontmatter } from '../choose/exposed.js';
