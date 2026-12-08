import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8');
const javascript = readFileSync(new URL('./app.js', import.meta.url), 'utf8');
const dom = new JSDOM(html, {
  runScripts: 'dangerously',
  url: 'http://127.0.0.1:4173/',
});

dom.window.scrollTo = () => {};
dom.window.eval(javascript);

const document = dom.window.document;

document.getElementById('homeCreate').click();
if (!document.querySelector('[data-view="search"]').classList.contains('is-active')) {
  throw new Error('Home to search navigation failed.');
}

document.querySelector('[data-select="v1"]').click();
if (!document.getElementById('selectionDock').classList.contains('is-visible')) {
  throw new Error('Source selection dock did not appear.');
}

document.getElementById('reviewFusion').click();
document.getElementById('createFusion').click();
if (!document.querySelector('[data-view="processing"]').classList.contains('is-active')) {
  throw new Error('Studio to processing navigation failed.');
}

document.querySelector('[data-view-target="result"]').click();
document.querySelector('[data-result-tab="chapters"]').click();
if (!document.querySelector('[data-result-panel="chapters"]').classList.contains('is-active')) {
  throw new Error('Result tabs did not switch panels.');
}

console.log('INTERACTION_CHECK=PASS');
