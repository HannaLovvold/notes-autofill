// AI Creator's Notes Autofill
// SillyTavern third-party extension
// Generates a one-paragraph AI summary of the current character card
// and writes it into the Creator's Notes field, then saves the character.

import {
    getContext,
    extension_settings,
} from '../../../extensions.js';

const MODULE = 'notes-autofill';

const DEFAULT_SETTINGS = {
    customPrompt: '',
};

function getSettings() {
    if (!extension_settings[MODULE]) {
        extension_settings[MODULE] = structuredClone(DEFAULT_SETTINGS);
    }
    for (const key of Object.keys(DEFAULT_SETTINGS)) {
        if (extension_settings[MODULE][key] === undefined) {
            extension_settings[MODULE][key] = DEFAULT_SETTINGS[key];
        }
    }
    return extension_settings[MODULE];
}

const DEFAULT_PROMPT = [
    'You are a character card catalog writer, not a roleplay character.',
    'You will be given the full contents of a roleplay character card.',
    'Write a concise, engaging, spoiler-free description of the character and the roleplay scenario they are designed for.',
    'It will be shown to prospective users in a character gallery listing, so sell the card.',
    'Describe WHAT the card is (who the character is, what the premise is, how the scenario works) — never what happens in a specific playthrough.',
    'Requirements:',
    '- Exactly ONE paragraph.',
    '- 3-6 sentences long.',
    '- No headings, no bullet points, no markdown, no quotes around the text.',
    '- Do not use placeholders like {{char}} or {{user}}; write out the character name.',
    '- Write in third person, present tense, as a character card description.',
    '- Output ONLY the paragraph text. No preamble, no explanations, no reasoning.',
    '',
    'CHARACTER CARD DATA:',
].join('\n');

/**
 * Collect the relevant fields of a character card to show the model.
 * @param {object} character Character object from context.characters
 * @returns {string} Card digest for the prompt
 */
function buildCardDigest(character) {
    const data = character?.data ?? {};
    const limit = (s, n) => typeof s === 'string' ? s.slice(0, n) : '';

    const parts = [
        `Name: ${character?.name ?? ''}`,
        data.creator ? `Creator: ${data.creator}` : '',
        data.tags?.length ? `Tags: ${data.tags.join(', ')}` : '',
        '\n[Description]',
        limit(data.description ?? character?.description, 12000),
        data.personality ? `\n[Personality]\n${limit(data.personality, 4000)}` : '',
        data.scenario ? `\n[Scenario]\n${limit(data.scenario, 4000)}` : '',
        data.first_mes ? `\n[First message]\n${limit(data.first_mes, 6000)}` : '',
        (Array.isArray(data.alternate_greetings) && data.alternate_greetings.length)
            ? `\n[Alternate greetings]\n${data.alternate_greetings.map(g => limit(g, 3000)).join('\n---\n')}`
            : '',
    ];

    return parts.filter(Boolean).join('\n');
}

/**
 * Strip reasoning/model-internal blocks and pick the best prose paragraph.
 * Handles e.g. koboldcpp "heretic" style outputs where the reply is prefixed
 * (and sometimes interleaved) with `<|channel>thought ...` reasoning, plus
 * common wrappers (code fences, "Here is...", quotes, markdown headings).
 * @param {string} text Raw model output
 * @returns {string} One paragraph of prose
 */
function cleanSummary(text) {
    let out = String(text ?? '').trim();

    if (!out || out === 'undefined' || out === 'null') {
        return '';
    }

    // Remove residual special/control tokens anywhere (e.g. <|channel>, <|message>, <|end>)
    out = out.replace(/<\|[^>\n]{0,40}>/g, '');
    // Drop code fences
    out = out.replace(/^```[a-z]*\s*/i, '').replace(/\s*```$/g, '');

    // Split into paragraphs on blank lines and single newlines kept as soft breaks
    const paragraphs = out
        .replace(/\r/g, '')
        .split(/\n{2,}/)
        .map(p => p.replace(/\n/g, ' ').replace(/\s{2,}/g, ' ').trim())
        .filter(Boolean);

    /**
     * Does this paragraph look like model reasoning / planning rather than
     * the requested prose answer?
     * @param {string} p Paragraph text
     * @returns {boolean} True if it looks like reasoning or scaffolding
     */
    const looksLikeScaffolding = (p) => {
        const low = p.toLowerCase();
        return low.startsWith('*')
            || low.startsWith('- ')
            || low.startsWith('#')
            || low.startsWith('>')
            || low.startsWith('thought')
            || low.startsWith('thinking')
            || low.startsWith('analysis')
            || low.startsWith('reasoning')
            || /^channel\s*(thought|thinking|reasoning)/.test(low)
            || /\bdraft\s*\d+\s*:/i.test(p)
            || /\bsentence\s*\d+\s*:/i.test(p)
            || /\battempt\s*\d+\b/i.test(p)
            || /option\s*\d+\s*:/i.test(low)
            || (low.includes('the user') && (low.includes('prompt') || low.includes('task')) && p.length < 400);
    };

    // Prefer the longest paragraph that reads like actual prose
    const prose = paragraphs
        .map(p => p.replace(/^(here('s| is) (a|the|your)[^\n:]*:?\s*)/i, '').replace(/^["']+|["']+$/g, ''))
        .filter(p => p.length >= 40 && !looksLikeScaffolding(p))
        .sort((a, b) => b.length - a.length);

    return (prose[0] ?? paragraphs[0] ?? '').trim();
}

/**
 * Generate a one-paragraph summary of a character card.
 * @param {number|null|undefined} [chid] Character index, defaults to the selected character
 * @param {object} [options]
 * @param {boolean} [options.silent] Suppress toast notifications
 * @returns {Promise<string>} The generated paragraph
 */
export async function generateCharacterSummary(chid, { silent = false } = {}) {
    const context = getContext();
    const rawId = chid ?? context.characterId;
    const id = typeof rawId === 'string' ? Number(rawId) : rawId;

    if (id === null || id === undefined || !context.characters[id]) {
        if (!silent) toastr.error('No character selected. Open a character card first.', 'Creator\'s Notes Autofill');
        throw new Error('No character selected');
    }

    const character = context.characters[id];
    const existingNotes = character.data?.creator_notes ?? character.creatorcomment ?? '';

    const settings = getSettings();
    const promptTemplate = settings.customPrompt?.trim() ? settings.customPrompt : DEFAULT_PROMPT;
    const cardDigest = buildCardDigest(character);
    const notesContext = existingNotes.trim() ? `\n(Existing notes, for context only — do not copy them: ${existingNotes.slice(0, 2000)})` : '';

    if (!context.onlineStatus) {
        if (!silent) toastr.error('Not connected to an AI backend. Connect a model first.', 'Creator\'s Notes Autofill');
        throw new Error('No API connection');
    }

    let summary = '';
    try {
        // generateRaw sends ONLY the given messages — no chat history, no
        // "Write <char>'s next reply" framing — so the model cannot mistake
        // this for the roleplay and continue the scene. This is the same
        // mechanism ST's Summarize extension uses.
        summary = await context.generateRaw({
            prompt: [{ role: 'user', content: `${cardDigest}${notesContext}` }],
            systemPrompt: promptTemplate,
            // Reasoning-style models (e.g. koboldcpp "heretic" builds) can emit
            // very long thinking blocks before the answer, so give a generous budget.
            responseLength: 3000,
        });
    } catch (error) {
        console.error(`[${MODULE}] Generation failed:`, error);
        if (!silent) toastr.error('AI generation failed. See console (F12) for details.', 'Creator\'s Notes Autofill');
        throw error;
    }

    console.debug(`[${MODULE}] raw model output:`, summary);
    summary = cleanSummary(summary);

    if (!summary || summary.length < 20) {
        if (!silent) toastr.warning('The model returned an empty or too-short summary. Try again or check your connection.', 'Creator\'s Notes Autofill');
        throw new Error('Empty summary');
    }

    return summary;
}

/**
 * Generate the summary and write it into the Creator's Notes field.
 * Saves the character card if the character editor is open on a saved character.
 * @param {number|null|undefined} [chid] Character index, defaults to the selected character
 * @param {object} [options]
 * @param {boolean} [options.silent] Suppress toast notifications
 * @returns {Promise<string>} The paragraph that was written
 */
export async function autofillCreatorNotes(chid, { silent = false } = {}) {
    const context = getContext();
    const rawId = chid ?? context.characterId;
    const id = typeof rawId === 'string' ? Number(rawId) : rawId;
    const summary = await generateCharacterSummary(id, { silent });

    const $textarea = jQuery('#creator_notes_textarea');

    if (context.menuType === 'create') {
        // New unsaved character: just update the form state (ST's own handler
        // on the input event writes it into create_save).
        if ($textarea.length) {
            $textarea.val(summary).trigger('input');
        }
    } else {
        // Saved character: persist directly via the edit API, then show the
        // result in the textarea. We deliberately do NOT trigger 'input' here —
        // that would fire ST's debounced character save a second time.
        if ($textarea.length) {
            $textarea.val(summary);
        }
        const saved = await saveCharacterCard(id ?? 0, summary);
        if (!saved && !silent) {
            throw new Error('Save failed');
        }
    }

    if (!silent) {
        toastr.success('Creator\'s Notes updated.', 'Creator\'s Notes Autofill');
    }

    return summary;
}

/**
 * Persist the creator notes directly to the character card via the edit API.
 * Mirrors what createOrEditCharacter() does for the /edit route.
 * @param {number} chid Character index
 * @param {string} notes New creator notes text
 * @returns {Promise<boolean>} Whether the save succeeded
 */
async function saveCharacterCard(chid, notes) {
    const context = getContext();
    const character = context.characters[chid];

    if (!character) {
        return false;
    }

    // Keep the in-memory character in sync (so the list tooltip updates without a reload)
    if (character.data) {
        character.data.creator_notes = notes;
    }
    character.creatorcomment = notes;

    const formData = new FormData();
    formData.set('avatar_url', character.avatar);
    formData.set('ch_name', character.name);
    formData.set('description', character.description ?? '');
    formData.set('personality', character.personality ?? '');
    formData.set('scenario', character.scenario ?? '');
    formData.set('first_mes', character.first_mes ?? '');
    formData.set('mes_example', character.mes_example ?? '');
    formData.set('creator_notes', notes);
    formData.set('system_prompt', character.data?.system_prompt ?? '');
    formData.set('post_history_instructions', character.data?.post_history_instructions ?? '');
    formData.set('tags', Array.isArray(character.data?.tags) ? character.data.tags.join(', ') : '');
    formData.set('creator', character.data?.creator ?? '');
    formData.set('character_version', character.data?.character_version ?? '');
    formData.set('talkativeness', String(character.talkativeness ?? 0.5));
    formData.set('fav', String(character.fav ?? false));
    formData.set('chat', character.chat ?? '');
    formData.set('create_date', character.create_date ?? '');
    if (Array.isArray(character.data?.alternate_greetings)) {
        for (const greeting of character.data.alternate_greetings) {
            formData.append('alternate_greetings', greeting);
        }
    }
    // Preserve foreign/unknown fields exactly as they were loaded
    if (typeof character.json_data === 'string' && character.json_data) {
        formData.set('json_data', character.json_data);
    }
    // Server expects a JSON string of the extensions object
    formData.set('extensions', JSON.stringify(character.data?.extensions ?? {}));

    // Clone headers but strip Content-Type so the browser sets the
    // multipart/form-data boundary automatically (edit endpoint takes FormData).
    const { 'Content-Type': _ct, ...headers } = context.getRequestHeaders();

    try {
        const response = await fetch('/api/characters/edit', {
            method: 'POST',
            headers: headers,
            body: formData,
        });

        if (!response.ok) {
            throw new Error(`HTTP ${response.status}`);
        }

        // Refresh the in-memory character from disk
        await context.getOneCharacter(character.avatar);
        context.eventSource.emit(context.eventTypes.CHARACTER_EDITED, { detail: { id: chid, character: context.characters[chid] } });
        return true;
    } catch (error) {
        console.error(`[${MODULE}] Failed to save character:`, error);
        toastr.error('Failed to save the character card. See console (F12) for details.', 'Creator\'s Notes Autofill');
        return false;
    }
}

/**
 * Show a popup with the current card summary (preview, no save).
 * @returns {Promise<void>}
 */
async function previewSummary() {
    try {
        const summary = await generateCharacterSummary();
        const context = getContext();
        const name = context.characters[context.characterId]?.name ?? 'Character';
        await context.callGenericPopup(
            `<h3>${escapeHtml(name)}</h3><p>${escapeHtml(summary)}</p>`,
            context.POPUP_TYPE.TEXT,
            '',
            { okButton: 'Close', wide: true },
        );
    } catch {
        // errors already toasted
    }
}

function escapeHtml(text) {
    return String(text)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}

/**
 * Insert a button into the Creator's Notes header of the character editor.
 */
function addEditorButton() {
    const buttonHtml = `
        <i id="notes_autofill_button" class="fa-solid fa-wand-magic-sparkles notes-autofill-icon"
            title="Generate a one-paragraph AI summary of this character card and write it to Creator's Notes"
            tabindex="0"></i>`;

    jQuery('#creator_notes_textarea').closest('.flex1').find('h4').first().append(buttonHtml);

    jQuery(document).on('click', '#notes_autofill_button', async function () {
        const $icon = jQuery(this);
        if ($icon.hasClass('notes-autofill-busy')) {
            return;
        }
        $icon.addClass('notes-autofill-busy').addClass('fa-spin');
        try {
            await autofillCreatorNotes();
        } catch {
            // errors already toasted
        } finally {
            $icon.removeClass('notes-autofill-busy').removeClass('fa-spin');
        }
    });
}

/**
 * Settings drawer item (Extensions panel): custom prompt override + preview button.
 */
async function addSettingsUI() {
    const context = getContext();
    const template = `
        <div class="notes-autofill-settings">
            <div class="inline-drawer">
                <div class="inline-drawer-toggle inline-drawer-header">
                    <b>Creator's Notes Autofill</b>
                    <div class="inline-drawer-icon fa-solid fa-circle-chevron-down"></div>
                </div>
                <div class="inline-drawer-content">
                    <label for="notes_autofill_custom_prompt" class="title_settings_label">
                        Custom prompt (leave empty to use the default)
                    </label>
                    <input id="notes_autofill_custom_prompt" class="text_pole" type="text"
                        placeholder="Custom prompt (leave empty to use the default)">
                    <div class="notes-autofill-buttons">
                        <div id="notes_autofill_preview_button" class="menu_button">
                            <i class="fa-solid fa-eye"></i>
                            <span>Preview summary</span>
                        </div>
                    </div>
                    <div class="notes-autofill-hint">
                        Click the ✨ wand icon in the character editor's Creator's Notes header to generate and save a one-paragraph AI description of the card. Or use the <code>/cardsummary</code> slash command.
                    </div>
                </div>
            </div>
        </div>`;

    // The extensions settings container used by all extensions
    const $container = jQuery('#extensions_settings');
    if (!$container.length) {
        return;
    }

    $container.append(template);

    jQuery('#notes_autofill_custom_prompt')
        .val(getSettings().customPrompt)
        .on('input', function () {
            getSettings().customPrompt = String(jQuery(this).val());
            context.saveSettingsDebounced();
        });

    jQuery(document).on('click', '#notes_autofill_preview_button', async function () {
        const $button = jQuery(this);
        $button.addClass('notes-autofill-busy');
        try {
            await previewSummary();
        } catch {
            // errors already toasted
        } finally {
            $button.removeClass('notes-autofill-busy');
        }
    });
}

/**
 * Register the /cardsummary slash command.
 */
function registerSlashCommand() {
    const context = getContext();
    const { SlashCommandParser, SlashCommand, SlashCommandArgument, SlashCommandNamedArgument, ARGUMENT_TYPE } = context;

    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'cardsummary',
        callback: async (namedArgs, unnamedArgs) => {
            try {
                const preview = String(namedArgs.preview ?? '').toLowerCase() === 'true';
                if (preview) {
                    return await generateCharacterSummary(undefined, { silent: true });
                }
                return await autofillCreatorNotes(undefined, { silent: true });
            } catch (error) {
                toastr.error(String(error?.message ?? error), 'Creator\'s Notes Autofill');
                return '';
            }
        },
        helpString: 'Generate a one-paragraph AI summary of the current character card and write it to Creator\'s Notes.',
        unnamedArgumentList: [
            new SlashCommandArgument(
                'character name or index (optional, defaults to selected)',
                [ARGUMENT_TYPE.STRING, ARGUMENT_TYPE.NUMBER],
                false,
            ),
        ],
        namedArguments: [
            new SlashCommandNamedArgument(
                'preview',
                'only return the summary text without saving',
                [ARGUMENT_TYPE.BOOLEAN],
                false,
                false,
                'false',
            ),
        ],
        returns: 'string',
    }));
}

/**
 * Activate hook (see manifest hooks).
 */
export function init() {
    addEditorButton();
    addSettingsUI();
    registerSlashCommand();
    console.debug(`[${MODULE}] activated`);
}
