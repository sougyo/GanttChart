#!/usr/bin/env node

'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const target = path.resolve(__dirname, '..', 'index.html');
const source = fs.readFileSync(target, 'utf8');

function extractFunction(name) {
  let start = source.indexOf(`async function ${name}(`);
  if (start === -1) start = source.indexOf(`function ${name}(`);
  assert.notStrictEqual(start, -1, `${name} must exist`);
  let depth = 0;
  let bodyStarted = false;
  for (let i = start; i < source.length; i++) {
    if (source[i] === '{') {
      depth++;
      bodyStarted = true;
    } else if (source[i] === '}') {
      depth--;
      if (bodyStarted && depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error(`Could not extract ${name}`);
}

const context = { DOMException };
vm.runInNewContext(extractFunction('inspectAutoSaveTarget'), context);
vm.runInNewContext(extractFunction('handlesReferToSameFile'), context);
vm.runInNewContext(extractFunction('rememberAutoSaveTarget'), context);
vm.runInNewContext(extractFunction('isStoredTargetForAnotherDocument'), context);
vm.runInNewContext(extractFunction('createNewAutoSaveHandle'), context);

function handleFor(contents) {
  return {
    getFile: async () => ({
      size: Buffer.byteLength(contents),
      text: async () => contents
    })
  };
}

function openFileNameDialog() {
  const elements = [];
  const listeners = new Map();
  const document = {
    createElement(tagName) {
      const element = {
        tagName, style: {}, children: [], removed: false,
        appendChild(child) { this.children.push(child); },
        addEventListener() {},
        remove() { this.removed = true; },
        focus() {},
        select() {}
      };
      elements.push(element);
      return element;
    },
    addEventListener(type, handler) { listeners.set(type, handler); },
    removeEventListener(type) { listeners.delete(type); },
    body: { appendChild() {} }
  };
  const dialogContext = { document, t: key => key };
  vm.runInNewContext(extractFunction('chooseNewAutoSaveFileName'), dialogContext);
  const result = dialogContext.chooseNewAutoSaveFileName();
  return {
    result,
    input: elements.find(element => element.tagName === 'input'),
    cancel: elements.find(element => element.tagName === 'button' && element.textContent === 'cancel'),
    overlay: elements.find(element => element.className === 'modal-overlay'),
    keyDown(target, options = {}) {
      const event = {
        key: 'Enter', target, defaultPrevented: false,
        preventDefault() { this.defaultPrevented = true; },
        ...options
      };
      const handler = listeners.get('keydown');
      if (handler) handler(event);
      return event;
    }
  };
}

async function run() {
  for (const composition of [{ isComposing: true }, { isComposing: false, keyCode: 229 }]) {
    const dialog = openFileNameDialog();
    dialog.input.value = '計画';
    const event = dialog.keyDown(dialog.input, composition);
    assert.strictEqual(event.defaultPrevented, false,
      'IME confirmation must retain its default behavior');
    assert.strictEqual(dialog.overlay.removed, false,
      'IME confirmation must keep the file name dialog open');
    dialog.keyDown(dialog.input);
    assert.strictEqual(await dialog.result, '計画.json',
      'Enter after composition must submit the file name with a JSON extension');
  }

  const cancelDialog = openFileNameDialog();
  const cancelEvent = cancelDialog.keyDown(cancelDialog.cancel);
  assert.strictEqual(cancelEvent.defaultPrevented, false,
    'Enter on Cancel must allow the native button activation');
  assert.strictEqual(cancelDialog.overlay.removed, false,
    'Enter on Cancel must not submit the file name');
  cancelDialog.cancel.onclick();
  assert.strictEqual(await cancelDialog.result, null,
    'activating Cancel must cancel file creation');

  const inputDialog = openFileNameDialog();
  inputDialog.input.value = 'release-plan.json';
  assert.strictEqual(inputDialog.keyDown(inputDialog.input).defaultPrevented, true,
    'Enter in the input must be handled by the file name dialog');
  assert.strictEqual(await inputDialog.result, 'release-plan.json');
  assert.strictEqual(inputDialog.overlay.removed, true);

  const chart = id => JSON.stringify({ id, rows: [], startDate: '2026-01-01', endDate: '2026-01-31' });

  assert.strictEqual(await context.inspectAutoSaveTarget(handleFor(chart('chart-a')), 'chart-a'), 'match');
  assert.strictEqual(await context.inspectAutoSaveTarget(handleFor(chart('chart-b')), 'chart-a'), 'mismatch');
  assert.strictEqual(await context.inspectAutoSaveTarget(handleFor('{broken'), 'chart-a'), 'invalid');
  assert.strictEqual(await context.inspectAutoSaveTarget(handleFor(''), 'chart-a'), 'invalid');
  assert.strictEqual(await context.inspectAutoSaveTarget(handleFor(''), 'chart-a', true), 'empty');
  assert.strictEqual(await context.inspectAutoSaveTarget(handleFor(JSON.stringify({ rows: [] })), 'chart-a'), 'invalid');

  const fileCEntry = {};
  const fileC = { isSameEntry: async other => other.entry === fileCEntry, entry: fileCEntry };
  const secondHandleForC = { isSameEntry: async other => other.entry === fileCEntry, entry: fileCEntry };
  context.knownAutoSaveTargets = [];
  context.loadAutoSaveHandleFromDB = async () => null;
  await context.rememberAutoSaveTarget(fileC, 'chart-a');
  assert.strictEqual(await context.isStoredTargetForAnotherDocument(secondHandleForC, 'chart-b'), true,
    'A -> C followed by B -> C must be rejected');
  assert.strictEqual(await context.isStoredTargetForAnotherDocument(secondHandleForC, 'chart-a'), false,
    'the original document may keep using its target');

  const createdFiles = [];
  const newHandle = { name: 'new-chart.json' };
  context.window = {
    showDirectoryPicker: async () => ({
      getFileHandle: async (name, options) => {
        if (!options || !options.create) {
          const error = new Error('not found');
          error.name = 'NotFoundError';
          throw error;
        }
        createdFiles.push(name);
        return newHandle;
      }
    })
  };
  assert.strictEqual(await context.createNewAutoSaveHandle(), newHandle,
    'new target creation must return the newly created file handle');
  assert.strictEqual(createdFiles.length, 1,
    'new target creation must create exactly one file');

  createdFiles.length = 0;
  assert.strictEqual(await context.createNewAutoSaveHandle('release-plan.json'), newHandle,
    'new target creation must accept a user-selected file name');
  assert.deepStrictEqual(createdFiles, ['release-plan.json'],
    'the user-selected file name must be used unchanged');

  context.window = {
    showDirectoryPicker: async () => ({
      getFileHandle: async () => newHandle
    })
  };
  await assert.rejects(
    context.createNewAutoSaveHandle('existing.json'),
    error => error.name === 'InvalidModificationError',
    'a user-selected file name must not overwrite an existing file'
  );

  assert.match(source, /put\(\{ handle, documentId \}, 'autoSave'\)/,
    'the persisted handle must be associated with a document ID');
  assert.match(source, /let state = \{\s+id: generateDocumentId\(\)/,
    'new charts must receive a persistent ID');
  assert.match(source, /stored\.documentId !== state\.id/,
    'startup restore must reject a handle for another document');
  assert.match(source, /deactivateAutoSave\(false\)/,
    'switching documents must retain the previous file association');
  assert.match(source, /if \(perm !== 'granted'\) return;/,
    'startup restore must stay disabled without permission');
  assert.match(source, /createWritable\(\{ keepExistingData: true \}\)/,
    'auto-save must preserve existing data until a complete write succeeds');
  assert.match(source, /await writable\.truncate\(new Blob\(\[json\]\)\.size\)/,
    'auto-save must truncate the preserved copy to the new JSON byte length');
  assert.match(source, /if \(writable\) \{\s+try \{ await writable\.abort\(\)/,
    'failed writes must explicitly abort the temporary file');
  assert.doesNotMatch(source, /showSaveFilePicker/,
    'auto-save must not use a save picker that can truncate an existing file before validation');
  assert.match(source, /showOpenFilePicker/,
    'existing auto-save targets must be selected without opening them for replacement');
  assert.match(source, /getFileHandle\(name, \{ create: true \}\)/,
    'new auto-save targets must be created only after confirming the name is unused');
  assert.match(source, /const fileName = await chooseNewAutoSaveFileName\(\);\s+if \(!fileName\) return;\s+handle = await createNewAutoSaveHandle\(fileName\)/,
    'new auto-save targets must ask the user for a file name');
  assert.match(source, /const saved = await doAutoSave\(\);\s+if \(saved && handle === autoSaveHandle\) \{\s+try \{\s+await storeAutoSaveHandle/,
    'the initial file write must succeed before handle persistence is attempted');
  assert.match(source, /if \(mode === 'existing' && await isStoredTargetForAnotherDocument/,
    'new file creation must not depend on reading persisted handle metadata');

  console.log('Auto-save safety checks passed.');
}

run().catch(error => {
  console.error(error);
  process.exit(1);
});
