import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, within, act } from '@testing-library/react';
import { AiSettingsModal } from '../../src/renderer/components/ai/AiSettingsModal';
import type { AiSchemaPolicy } from '../../src/shared/types/ai';

const URL_CLOUD = 'https://api.example.com/v1/chat/completions';

const ai = () => window.unwalldbApi.ai;
const field = (id: string) => screen.getByTestId(id) as HTMLInputElement;
const change = (id: string, value: string) => fireEvent.change(screen.getByTestId(id), { target: { value } });
const click = (id: string) => fireEvent.click(screen.getByTestId(id));

/** Adds providers and settings through the mock itself, so later saves keep them */
async function seed(options: { active?: 'ollama' | 'cloud'; schemaPolicy?: AiSchemaPolicy; key?: string } = {}) {
  await ai().saveProvider({ name: 'Cloud', kind: 'external', chatUrl: URL_CLOUD, apiKey: options.key ?? 'sk-test-abcdef1234' });
  if (options.active) {
    await ai().setActive({ providerId: options.active === 'cloud' ? 'ai-2' : 'builtin-ollama', model: 'llama3.2' });
    // The policy afterwards: setActive would turn All Table Names off for the external one
    await ai().saveSettings({ timeoutSec: 120, schemaPolicy: options.schemaPolicy ?? 'selected-only' });
  }
  vi.mocked(ai().saveProvider).mockClear();
  vi.mocked(ai().saveSettings).mockClear();
  vi.mocked(ai().setActive).mockClear();
  vi.mocked(ai().setProviderModel).mockClear();
}

async function open(onClose = vi.fn()) {
  render(<AiSettingsModal onClose={onClose} />);
  await screen.findByTestId('ai-active-summary');
  return onClose;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

const status = (id: string) => within(screen.getByTestId(`ai-provider-row-${id}`)).getAllByRole('cell')[5];

/** Opens a row's model list and picks a model */
async function pick(id: string, model: string) {
  click(`ai-row-model-btn-${id}`);
  await screen.findByTestId(`ai-row-model-${id}`);
  change(`ai-row-model-${id}`, model);
  await waitFor(() => expect(field(`ai-row-model-${id}`)).not.toBeDisabled());
}

describe('AiSettingsModal: what it shows', () => {
  it('lists providers with their model, key status and the one in use', async () => {
    await seed({ active: 'cloud' });
    await ai().saveProvider({ name: 'Short', kind: 'internal', chatUrl: 'http://gpu/v1/chat/completions', apiKey: 'abc' });
    await open();

    expect(screen.getByRole('dialog')).toHaveTextContent('AI Settings');
    expect(screen.getByTestId('ai-active-summary')).toHaveTextContent('In use: Cloud · llama3.2');
    expect(field('ai-timeout-input').value).toBe('120');
    expect(field('ai-policy-select').value).toBe('selected-only');
    // The table is the only place to choose a model
    expect(screen.queryByTestId('ai-provider-select')).toBeNull();
    expect(screen.queryByTestId('ai-model-input')).toBeNull();
    expect(screen.queryByTestId('ai-fetch-models-btn')).toBeNull();

    const cloud = screen.getByTestId('ai-provider-row-ai-2');
    expect(cloud).toHaveTextContent('Cloud');
    expect(cloud).toHaveTextContent('External');
    expect(cloud).toHaveTextContent(URL_CLOUD);
    expect(cloud).toHaveTextContent('Set (••••1234)');
    expect(screen.getByTestId('ai-row-model-btn-ai-2')).toHaveTextContent('llama3.2');
    expect(status('ai-2')).toHaveTextContent('● In use');
    expect(status('builtin-ollama')).toHaveTextContent('-');
    expect(screen.getByTestId('ai-row-model-btn-builtin-ollama')).toHaveTextContent('Choose…');
    expect(screen.getByTestId('ai-provider-row-ai-3').textContent).toContain('Set');
    expect(screen.getByTestId('ai-provider-row-ai-3')).not.toHaveTextContent('••••');
    expect(screen.getByTestId('ai-provider-row-builtin-ollama')).toHaveTextContent('None');
  });

  it('starts with nothing in use and nothing to test or activate', async () => {
    await open();
    expect(screen.getByTestId('ai-active-summary')).toHaveTextContent('No provider in use');
    expect(field('ai-test-btn')).toBeDisabled();
    expect(field('ai-activate-btn-builtin-ollama')).toBeDisabled();
    expect(field('ai-save-settings-btn')).not.toBeDisabled();
  });

  it('shows loadError and blocks everything that writes', async () => {
    await seed({ active: 'ollama' });
    const snapshot = await ai().getConfig();
    vi.mocked(ai().getConfig).mockResolvedValue({ ...snapshot, loadError: 'ai-settings.json is damaged' });
    await open();
    expect(screen.getByTestId('ai-load-error')).toHaveTextContent('ai-settings.json is damaged');
    expect(field('ai-save-settings-btn')).toBeDisabled();
    expect(field('ai-delete-btn-ai-2')).toBeDisabled();
    click('ai-add-provider-btn');
    expect(field('ai-form-save-btn')).toBeDisabled();
  });

  it('shows a failure to load', async () => {
    vi.mocked(ai().getConfig).mockRejectedValue(new Error('no handler'));
    render(<AiSettingsModal onClose={vi.fn()} />);
    expect(await screen.findByTestId('ai-load-error')).toHaveTextContent('no handler');
  });
});

describe('AiSettingsModal: choosing a model and putting it in use', () => {
  it('a model picked in the table is saved for that provider; Active puts it in use', async () => {
    await seed({ active: 'ollama' });
    await open();
    expect(field('ai-activate-btn-ai-2')).toBeDisabled();
    expect(field('ai-activate-btn-builtin-ollama')).toBeDisabled();
    await pick('ai-2', 'qwen2.5-coder');
    expect(ai().fetchModels).toHaveBeenCalledWith('ai-2');
    expect(ai().setProviderModel).toHaveBeenCalledWith({ providerId: 'ai-2', model: 'qwen2.5-coder' });
    expect(screen.getByTestId('ai-settings-status')).toHaveTextContent('Cloud: qwen2.5-coder saved. Click Active to use it');
    expect(ai().setActive).not.toHaveBeenCalled();
    expect(screen.getByTestId('ai-active-summary')).toHaveTextContent('In use: Ollama (Local) · llama3.2');

    click('ai-activate-btn-ai-2');
    await waitFor(() => expect(screen.getByTestId('ai-active-summary')).toHaveTextContent('In use: Cloud · qwen2.5-coder'));
    expect(ai().setActive).toHaveBeenCalledWith({ providerId: 'ai-2', model: 'qwen2.5-coder' });
    expect(screen.getByTestId('ai-external-warning')).toBeInTheDocument();
    expect(status('ai-2')).toHaveTextContent('● In use');
    expect(field('ai-activate-btn-ai-2')).toBeDisabled();
    expect(field('ai-activate-btn-builtin-ollama')).not.toBeDisabled();
  });

  it('a new model for the provider in use waits for Active', async () => {
    await seed({ active: 'ollama' });
    await open();
    await pick('builtin-ollama', 'qwen2.5-coder');
    expect(screen.getByTestId('ai-active-summary')).toHaveTextContent('In use: Ollama (Local) · llama3.2');
    expect(field('ai-activate-btn-builtin-ollama')).not.toBeDisabled();
    click('ai-activate-btn-builtin-ollama');
    await waitFor(() => expect(screen.getByTestId('ai-active-summary')).toHaveTextContent('· qwen2.5-coder'));
  });

  it('Active keeps an unsaved timeout', async () => {
    await seed({ active: 'ollama' });
    await ai().setProviderModel({ providerId: 'ai-2', model: 'gpt-x' });
    await open();
    change('ai-timeout-input', '45');
    click('ai-activate-btn-ai-2');
    await waitFor(() => expect(ai().setActive).toHaveBeenCalledWith({ providerId: 'ai-2', model: 'gpt-x' }));
    await screen.findByTestId('ai-external-warning');
    expect(field('ai-timeout-input').value).toBe('45');
  });

  it('shows a refused model save', async () => {
    await seed({ active: 'ollama' });
    vi.mocked(ai().setProviderModel).mockResolvedValue({ ok: false, error: 'disk full' });
    await open();
    await pick('ai-2', 'gpt-x');
    expect(screen.getByTestId('ai-settings-status')).toHaveTextContent('disk full');
  });

  it.each([
    [{ ok: false, models: [], error: 'HTTP 401' }, 'HTTP 401'],
    [{ ok: true, models: [] }, 'No models returned'],
  ])('a model list that fails reports %j in the row', async (result, text) => {
    await seed();
    vi.mocked(ai().fetchModels).mockResolvedValue(result);
    await open();
    click('ai-row-model-btn-ai-2');
    expect(await screen.findByTestId('ai-row-model-error-ai-2')).toHaveTextContent(text);
  });

  it('drops a late model list after the provider is edited', async () => {
    await seed();
    await open();
    const late = deferred<{ ok: boolean; models: string[] }>();
    vi.mocked(ai().fetchModels).mockReturnValueOnce(late.promise);
    click('ai-row-model-btn-ai-2');
    click('ai-edit-btn-ai-2');
    click('ai-form-save-btn');
    await waitFor(() => expect(screen.queryByTestId('ai-provider-form')).toBeNull());
    await act(async () => late.resolve({ ok: true, models: ['stale'] }));
    expect(screen.queryByTestId('ai-row-model-ai-2')).toBeNull();
    expect(screen.getByTestId('ai-row-model-btn-ai-2')).toHaveTextContent('Choose…');
  });
});

describe('AiSettingsModal: test and save', () => {
  it('Test Connection tests the one in use with the unsaved timeout', async () => {
    await seed({ active: 'ollama' });
    const reply = deferred<{ ok: boolean; seconds: number }>();
    vi.mocked(ai().testConnection).mockReturnValue(reply.promise);
    await open();
    change('ai-timeout-input', '45');
    click('ai-test-btn');
    expect(screen.getByTestId('ai-test-result')).toHaveTextContent('Testing…');
    expect(ai().testConnection).toHaveBeenCalledWith({ providerId: 'builtin-ollama', model: 'llama3.2', timeoutSec: 45 });
    await act(async () => reply.resolve({ ok: true, seconds: 1.2 }));
    expect(screen.getByTestId('ai-test-result')).toHaveTextContent('Connected (1.2s)');
    expect(ai().saveSettings).not.toHaveBeenCalled();
  });

  it('a failed test shows only the reason', async () => {
    await seed({ active: 'cloud' });
    vi.mocked(ai().testConnection).mockResolvedValue({ ok: false, reason: 'HTTP 403', seconds: 0.4 });
    await open();
    click('ai-test-btn');
    await waitFor(() => expect(screen.getByTestId('ai-test-result').textContent).toBe('HTTP 403'));
  });

  it('ignores a test reply that arrives after Active changed the provider', async () => {
    await seed({ active: 'ollama' });
    await ai().setProviderModel({ providerId: 'ai-2', model: 'gpt-x' });
    const test = deferred<{ ok: boolean; seconds: number }>();
    vi.mocked(ai().testConnection).mockReturnValue(test.promise);
    await open();
    click('ai-test-btn');
    click('ai-activate-btn-ai-2');
    await screen.findByTestId('ai-external-warning');
    await act(async () => test.resolve({ ok: true, seconds: 9 }));
    expect(screen.getByTestId('ai-test-result').textContent).toBe('');
  });

  it.each(['9', '301', '', '12.5'])('timeout "%s" blocks Test and Save', async (value) => {
    await seed({ active: 'ollama' });
    await open();
    change('ai-timeout-input', value);
    expect(screen.getByTestId('ai-timeout-error')).toHaveTextContent('10–300');
    expect(field('ai-test-btn')).toBeDisabled();
    expect(field('ai-save-settings-btn')).toBeDisabled();
  });

  it('Save sends only the timeout and policy, and shows a refusal', async () => {
    await seed({ active: 'ollama' });
    await open();
    change('ai-timeout-input', '300');
    click('ai-save-settings-btn');
    expect(await screen.findByTestId('ai-settings-status')).toHaveTextContent('Settings saved');
    expect(ai().saveSettings).toHaveBeenCalledWith({ timeoutSec: 300, schemaPolicy: 'selected-only' });
    expect(ai().setActive).not.toHaveBeenCalled();
    expect(screen.getByTestId('ai-active-summary')).toHaveTextContent('In use: Ollama (Local) · llama3.2');

    vi.mocked(ai().saveSettings).mockResolvedValue({ ok: false, error: 'disk full' });
    click('ai-save-settings-btn');
    await waitFor(() => expect(screen.getByTestId('ai-settings-status')).toHaveTextContent('disk full'));
  });
});

describe('AiSettingsModal: external providers', () => {
  const allNames = () => within(screen.getByTestId('ai-policy-select')).getByRole('option', {
    name: 'All Table Names (Local / Internal only)',
  }) as HTMLOptionElement;

  it('warns, disables All Table Names and switches it to Selected Tables Only once one is in use', async () => {
    await seed({ active: 'ollama', schemaPolicy: 'all-names-local' });
    await ai().setProviderModel({ providerId: 'ai-2', model: 'gpt-x' });
    await open();
    expect(screen.queryByTestId('ai-external-warning')).toBeNull();
    expect(allNames().disabled).toBe(false);

    click('ai-activate-btn-ai-2');
    expect(await screen.findByTestId('ai-external-warning')).toHaveTextContent(
      'Warning: External provider — SQL queries and selected schema metadata will be sent outside your network. Row data and credentials are never sent.'
    );
    expect(allNames().disabled).toBe(true);
    expect(field('ai-policy-select').value).toBe('selected-only');

    expect(screen.queryByTestId('ai-referenced-note')).toBeNull();
    change('ai-policy-select', 'referenced-and-selected');
    expect(screen.getByTestId('ai-referenced-note')).toBeInTheDocument();
  });

  it('switches the policy when a loaded external provider has All Table Names', async () => {
    await seed({ active: 'cloud', schemaPolicy: 'all-names-local' });
    await open();
    await waitFor(() => expect(field('ai-policy-select').value).toBe('selected-only'));
  });

  it('switches the policy when the provider in use is edited to External', async () => {
    await seed();
    // The built-in Ollama keeps its kind, so use a provider of our own
    await ai().saveProvider({ name: 'GPU', kind: 'internal', chatUrl: 'http://gpu/v1/chat/completions' });
    await ai().setActive({ providerId: 'ai-3', model: 'm' });
    await ai().saveSettings({ timeoutSec: 120, schemaPolicy: 'all-names-local' });
    await open();
    click('ai-edit-btn-ai-3');
    change('ai-form-kind', 'external');
    click('ai-form-save-btn');
    await screen.findByTestId('ai-external-warning');
    // The switch is an effect that runs one render after the warning appears
    await waitFor(() => expect(field('ai-policy-select').value).toBe('selected-only'));
  });
});

describe('AiSettingsModal: thinking', () => {
  it('the provider form shows and saves the thinking setting', async () => {
    await seed();
    await ai().setProviderThinking({ providerId: 'ai-2', thinking: 'off' });
    await open();
    click('ai-edit-btn-ai-2');
    expect(field('ai-form-thinking').value).toBe('off');
    change('ai-form-thinking', 'default');
    click('ai-form-save-btn');
    await waitFor(() => expect(ai().saveProvider).toHaveBeenCalledWith(expect.objectContaining({ id: 'ai-2', thinking: 'default' })));
    click('ai-add-provider-btn');
    expect(field('ai-form-thinking').value).toBe('default');
  });
});

describe('AiSettingsModal: checking a provider before saving it', () => {
  it('checks what is typed in the form and reports the models found', async () => {
    await seed();
    await open();
    click('ai-add-provider-btn');
    change('ai-form-name', 'Forest');
    change('ai-form-kind', 'external');
    change('ai-form-url', ' https://ai.example.org/api/chat/completions ');
    change('ai-form-key', 'sk-test-typed000001');
    click('ai-form-check-btn');
    expect(await screen.findByTestId('ai-form-check-result')).toHaveTextContent('Connected: 2 models found');
    expect(ai().checkProvider).toHaveBeenCalledWith({
      name: 'Forest', kind: 'external', chatUrl: 'https://ai.example.org/api/chat/completions', thinking: 'default', apiKey: 'sk-test-typed000001',
    });
    // Nothing is saved by a check
    expect(ai().saveProvider).not.toHaveBeenCalled();
  });

  it('shows why a check failed, and clears it when the address changes', async () => {
    await seed();
    await open();
    vi.mocked(ai().checkProvider).mockResolvedValueOnce({ ok: false, models: [], error: 'The address answered, but not with JSON' });
    click('ai-add-provider-btn');
    change('ai-form-url', 'https://ai.example.org/chat/completions');
    click('ai-form-check-btn');
    expect(await screen.findByTestId('ai-form-check-result')).toHaveTextContent('not with JSON');
    change('ai-form-url', 'https://ai.example.org/api/chat/completions');
    expect(screen.queryByTestId('ai-form-check-result')).toBeNull();
  });

  it('checks an edited provider with its saved key when none is typed', async () => {
    await seed();
    await open();
    click('ai-edit-btn-ai-2');
    click('ai-form-check-btn');
    await screen.findByTestId('ai-form-check-result');
    expect(ai().checkProvider).toHaveBeenCalledWith({ id: 'ai-2', name: 'Cloud', kind: 'external', chatUrl: URL_CLOUD, thinking: 'default' });
  });

  it('needs a URL before it can check', async () => {
    await seed();
    await open();
    click('ai-add-provider-btn');
    expect(field('ai-form-check-btn')).toBeDisabled();
  });
});

describe('AiSettingsModal: providers', () => {
  it('adds a provider and keeps the unsaved settings', async () => {
    await seed({ active: 'ollama' });
    await open();
    change('ai-timeout-input', '200');
    click('ai-add-provider-btn');
    expect(screen.getByTestId('ai-provider-form')).toHaveTextContent('Must end with /chat/completions');
    expect(screen.getByTestId('ai-provider-form')).toHaveTextContent(
      'Local = this computer only; a server on your network is Internal'
    );
    expect(field('ai-form-key').type).toBe('password');
    change('ai-form-name', 'GPU box');
    change('ai-form-kind', 'internal');
    change('ai-form-url', 'http://gpu:8000/v1/chat/completions');
    click('ai-form-save-btn');
    await waitFor(() => expect(screen.queryByTestId('ai-provider-form')).toBeNull());
    expect(vi.mocked(ai().saveProvider).mock.calls[0][0]).toEqual({
      name: 'GPU box', kind: 'internal', chatUrl: 'http://gpu:8000/v1/chat/completions', thinking: 'default',
    });
    expect(screen.getByTestId('ai-provider-row-ai-3')).toHaveTextContent('GPU box');
    expect(field('ai-timeout-input').value).toBe('200');
  });

  it('edits without sending a key unless one is typed or cleared', async () => {
    await seed();
    await open();
    click('ai-edit-btn-ai-2');
    expect(field('ai-form-key').value).toBe('');
    expect(field('ai-form-key').placeholder).toBe('Leave blank to keep the saved key');
    click('ai-form-save-btn');
    await waitFor(() => expect(screen.queryByTestId('ai-provider-form')).toBeNull());
    expect(vi.mocked(ai().saveProvider).mock.calls[0][0]).toEqual({
      id: 'ai-2', name: 'Cloud', kind: 'external', chatUrl: URL_CLOUD, thinking: 'default',
    });

    click('ai-edit-btn-ai-2');
    change('ai-form-key', 'typed-then-dropped');
    click('ai-form-clear-key');
    expect(field('ai-form-key')).toBeDisabled();
    expect(field('ai-form-key').value).toBe('');
    click('ai-form-save-btn');
    await waitFor(() => expect(screen.queryByTestId('ai-provider-form')).toBeNull());
    expect(vi.mocked(ai().saveProvider).mock.calls[1][0]).toEqual({
      id: 'ai-2', name: 'Cloud', kind: 'external', chatUrl: URL_CLOUD, thinking: 'default', clearKey: true,
    });
  });

  it('shows a refused provider save in the form and keeps what was typed', async () => {
    vi.mocked(ai().saveProvider).mockResolvedValue({ ok: false, error: 'Name already in use' });
    await open();
    click('ai-add-provider-btn');
    change('ai-form-name', 'Ollama (Local)');
    click('ai-form-save-btn');
    expect(await screen.findByTestId('ai-form-error')).toHaveTextContent('Name already in use');
    expect(field('ai-form-name').value).toBe('Ollama (Local)');
  });

  it('deletes after confirmation', async () => {
    await seed({ active: 'ollama' });
    await open();
    click('ai-delete-btn-ai-2');
    expect(ai().deleteProvider).not.toHaveBeenCalled();
    click('ai-delete-confirm-btn');
    await waitFor(() => expect(screen.queryByTestId('ai-provider-row-ai-2')).toBeNull());
    expect(ai().deleteProvider).toHaveBeenCalledWith('ai-2');
    expect(screen.getByTestId('ai-active-summary')).toHaveTextContent('In use: Ollama (Local) · llama3.2');
  });

  it('shows a refused delete', async () => {
    await seed();
    vi.mocked(ai().deleteProvider).mockResolvedValue({ ok: false, error: 'vault is locked' });
    await open();
    click('ai-delete-btn-ai-2');
    click('ai-delete-confirm-btn');
    expect(await screen.findByTestId('ai-delete-error')).toHaveTextContent('vault is locked');
  });

  it('cannot delete the active provider, and Ollama has no Delete', async () => {
    await seed({ active: 'cloud' });
    await open();
    expect(field('ai-delete-btn-ai-2')).toBeDisabled();
    expect(field('ai-delete-btn-ai-2').title).toBe('The active provider cannot be deleted');
    expect(screen.queryByTestId('ai-delete-btn-builtin-ollama')).toBeNull();
    // Its name and kind are fixed; the URL and key can change
    click('ai-edit-btn-builtin-ollama');
    expect(field('ai-form-name')).toBeDisabled();
    expect(field('ai-form-kind')).toBeDisabled();
    expect(field('ai-form-url')).not.toBeDisabled();
  });

  const focusInDialog = () => screen.getByRole('dialog').contains(document.activeElement);

  it('keeps focus in the dialog, so Esc still works, after a provider save', async () => {
    await open();
    click('ai-add-provider-btn');
    change('ai-form-name', 'GPU box');
    screen.getByTestId('ai-form-save-btn').focus();
    click('ai-form-save-btn');
    await waitFor(() => expect(screen.queryByTestId('ai-provider-form')).toBeNull());
    expect(focusInDialog()).toBe(true);
  });

  it('keeps focus in the dialog while a test is pending', async () => {
    await seed({ active: 'ollama' });
    vi.mocked(ai().testConnection).mockReturnValue(deferred<{ ok: boolean; seconds: number }>().promise);
    await open();
    screen.getByTestId('ai-test-btn').focus();
    click('ai-test-btn');
    expect(document.activeElement).not.toBe(screen.getByTestId('ai-test-btn'));
    expect(focusInDialog()).toBe(true);
  });

  it('keeps a half-typed form through a delete confirmation', async () => {
    await seed();
    await open();
    click('ai-add-provider-btn');
    change('ai-form-name', 'Half typed');

    click('ai-delete-btn-ai-2');
    fireEvent.click(within(screen.getByTestId('ai-provider-row-ai-2')).getByRole('button', { name: 'Cancel' }));
    expect(field('ai-form-name').value).toBe('Half typed');

    click('ai-delete-btn-ai-2');
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(screen.queryByTestId('ai-delete-confirm-btn')).toBeNull();
    expect(field('ai-form-name').value).toBe('Half typed');

    click('ai-delete-btn-ai-2');
    click('ai-delete-confirm-btn');
    await waitFor(() => expect(screen.queryByTestId('ai-provider-row-ai-2')).toBeNull());
    expect(field('ai-form-name').value).toBe('Half typed');
  });

  it('a rejected test does not show the raw error', async () => {
    await seed({ active: 'ollama' });
    vi.mocked(ai().testConnection).mockRejectedValue(new Error('connect to http://secret-host failed'));
    await open();
    click('ai-test-btn');
    await waitFor(() => expect(screen.getByTestId('ai-test-result').textContent).toBe('Connection failed'));
  });

  it('Esc closes the form or confirmation first; Close closes the modal', async () => {
    await seed();
    const onClose = await open();
    const escape = () => fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });

    click('ai-add-provider-btn');
    escape();
    expect(screen.queryByTestId('ai-provider-form')).toBeNull();
    click('ai-delete-btn-ai-2');
    escape();
    expect(screen.queryByTestId('ai-delete-confirm-btn')).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    escape();
    expect(onClose).toHaveBeenCalledTimes(1);

    click('ai-add-provider-btn');
    click('ai-close-btn');
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
