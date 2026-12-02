// e2e specs perform gestures (agent brief, "Definition of done for interactive work"; round 2 of
// 2026-11-29). A spec under web/e2e must not build the events a person's input makes: a
// ClipboardEvent or DragEvent, any 'paste' or 'drop' event, or an input event to dispatch (mouse,
// pointer, key, input, focus, touch, wheel), and must not call click(), focus() or blur() on an
// element in the page (round 2's review) or a Puppeteer call that focuses one that way first
// (page.focus(), page.type(selector), handle.press(); the second review). It pastes with a real ⌘V of text on the system
// clipboard, drags with the mouse in steps, clicks and types with the harness. Every exception is
// in web/e2e/synthetic-gestures.json with its count and why (a native HTML5 drop can't be finished
// in headless Firefox); a file with more sites of a kind than its entry fails, and so does an entry
// that counts more than the file has, so the list only shrinks.

/** Constructors whose events only a person's input makes. */
const ALWAYS = new Set(['ClipboardEvent', 'DragEvent']);
/** Event types never built by hand, whatever builds them. */
const NEVER_TYPES = new Set(['paste', 'drop']);
/** Constructors of input events. */
const INPUT = new Set([
  'MouseEvent',
  'PointerEvent',
  'KeyboardEvent',
  'InputEvent',
  'FocusEvent',
  'TouchEvent',
  'WheelEvent',
  'CompositionEvent',
]);
/** Input event types, when built as a plain Event or CustomEvent. */
const INPUT_TYPES = new Set([
  'click',
  'dblclick',
  'auxclick',
  'contextmenu',
  'mousedown',
  'mouseup',
  'mousemove',
  'mouseover',
  'mouseenter',
  'mouseleave',
  'pointerdown',
  'pointerup',
  'pointermove',
  'pointerover',
  'pointerenter',
  'pointerleave',
  'keydown',
  'keyup',
  'keypress',
  'input',
  'beforeinput',
  'focus',
  'blur',
  'focusin',
  'focusout',
  'wheel',
  'touchstart',
  'touchend',
  'touchmove',
  'copy',
  'cut',
  'dragstart',
  'dragenter',
  'dragover',
  'dragleave',
  'dragend',
]);

/** The kind of synthetic gesture a `new X(...)` builds, or null when it builds none. */
export function gestureKind(node) {
  if (node.callee.type !== 'Identifier') return null;
  const name = node.callee.name;
  const first = node.arguments[0];
  const type =
    first && first.type === 'Literal' && typeof first.value === 'string' ? first.value : null;
  if (ALWAYS.has(name)) return name;
  if (type && NEVER_TYPES.has(type)) return `${type} event`;
  if (INPUT.has(name)) return name;
  if ((name === 'Event' || name === 'CustomEvent') && type && INPUT_TYPES.has(type))
    return `Event('${type}')`;
  return null;
}

/**
 * Element methods that fake a gesture in the page: click() dispatches an untrusted click with no
 * pointerdown, no pointer path and no focus change (the harness's click() was one until round 2's
 * review); focus() and blur() move the focus with no press or Tab.
 */
const ELEMENT_GESTURES = new Set(['click', 'focus', 'blur']);
/** Puppeteer calls whose function argument runs in the page. */
const IN_PAGE = new Set(['evaluate', 'evaluateHandle', '$eval', '$$eval', 'waitForFunction']);

/** True when `node` sits in a function that Puppeteer runs in the page. */
function inPage(node) {
  for (let n = node.parent; n; n = n.parent) {
    if (
      (n.type === 'ArrowFunctionExpression' || n.type === 'FunctionExpression') &&
      n.parent?.type === 'CallExpression' &&
      n.parent.arguments.includes(n) &&
      n.parent.callee.type === 'MemberExpression' &&
      n.parent.callee.property.type === 'Identifier' &&
      IN_PAGE.has(n.parent.callee.property.name)
    )
      return true;
  }
  return false;
}

/**
 * Puppeteer calls made from the test that run el.focus() in the page before they act: Page and
 * Frame focus(selector) and type(selector, text), ElementHandle focus(), type(text) and
 * press(key). The keys are real, but the focus gets there with no press or Tab, the same fake as
 * el.focus() in the page (round 2's second review: the rule saw only that one). page.keyboard's
 * type() and press() and the harness's press(page, …) are real input.
 */
const FOCUSING = new Map([
  ['focus', 'page.focus()'],
  ['type', 'page.type()'],
  ['press', 'handle.press()'],
]);

/** True for `keyboard` and `<anything>.keyboard`: Puppeteer's real keyboard. */
const isKeyboard = (node) =>
  (node.type === 'Identifier' && node.name === 'keyboard') ||
  (node.type === 'MemberExpression' &&
    node.property.type === 'Identifier' &&
    node.property.name === 'keyboard');

/**
 * The kind of element gesture a call fakes: `el.click()` in the page, or a Puppeteer call that
 * focuses with el.focus() first (`page.focus()`, `page.type()`, `handle.press()`); else null.
 */
export function elementGestureKind(node) {
  const callee = node.callee;
  if (callee.type !== 'MemberExpression' || callee.property.type !== 'Identifier') return null;
  const name = callee.property.name;
  if (inPage(node)) {
    // el.focus() takes options ({ preventScroll }); click() and blur() take none.
    const most = name === 'focus' ? 1 : 0;
    return ELEMENT_GESTURES.has(name) && node.arguments.length <= most ? `el.${name}()` : null;
  }
  return FOCUSING.has(name) && !isKeyboard(callee.object) ? FOCUSING.get(name) : null;
}

const base = (filename) => filename.split(/[\\/]/).pop();

/** @type {import('eslint').Rule.RuleModule} */
export default {
  meta: {
    type: 'problem',
    docs: { description: 'e2e specs perform gestures instead of building their events' },
    messages: {
      synthetic:
        'A synthetic {{kind}} ({{count}} in this file, {{allowed}} allowed): perform the gesture ' +
        'with real input (harness press/click/hover, keyboard, a real ⌘V), or add an entry with ' +
        'its reason to web/e2e/synthetic-gestures.json.',
      stale:
        'web/e2e/synthetic-gestures.json allows {{allowed}} synthetic {{kind}} here and the file ' +
        'has {{count}}: lower the entry.',
    },
    schema: [
      {
        type: 'object',
        properties: { allow: { type: 'array' } },
        additionalProperties: false,
      },
    ],
  },
  create(context) {
    const file = base(context.filename);
    const allow = (context.options[0]?.allow ?? []).filter((e) => e.file === file);
    const sites = new Map();
    return {
      NewExpression(node) {
        const kind = gestureKind(node);
        if (!kind) return;
        if (!sites.has(kind)) sites.set(kind, []);
        sites.get(kind).push(node);
      },
      CallExpression(node) {
        const kind = elementGestureKind(node);
        if (!kind) return;
        if (!sites.has(kind)) sites.set(kind, []);
        sites.get(kind).push(node);
      },
      'Program:exit'(program) {
        for (const [kind, nodes] of sites) {
          const allowed = allow.filter((e) => e.kind === kind).reduce((n, e) => n + e.count, 0);
          if (nodes.length <= allowed) continue;
          for (const node of nodes)
            context.report({
              node,
              messageId: 'synthetic',
              data: { kind, count: String(nodes.length), allowed: String(allowed) },
            });
        }
        for (const entry of allow) {
          const count = sites.get(entry.kind)?.length ?? 0;
          if (count < entry.count)
            context.report({
              node: program,
              messageId: 'stale',
              data: { kind: entry.kind, count: String(count), allowed: String(entry.count) },
            });
        }
      },
    };
  },
};
