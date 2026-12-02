// The web library's string rule (agent brief: no literal UI strings in code; WP-10.3). Text in JSX
// and in user-visible attributes must come from the catalog through t(). eslint-plugin-react's
// jsx-no-literals does not support ESLint 10, and its noAttributeStrings also flags className.
const VISIBLE = new Set([
  'alt',
  'aria-description',
  'aria-label',
  'aria-placeholder',
  'aria-roledescription',
  'aria-valuetext',
  'label',
  'placeholder',
  'title',
]);

const words = (s) => /\p{L}/u.test(s);

/** @type {import('eslint').Rule.RuleModule} */
export default {
  meta: {
    type: 'problem',
    docs: { description: 'UI text comes from the string catalog (t())' },
    messages: { literal: 'UI text "{{text}}" must come from the string catalog: use t().' },
    schema: [],
  },
  create(context) {
    const report = (node, text) =>
      context.report({ node, messageId: 'literal', data: { text: text.trim().slice(0, 40) } });
    const literalText = (node) => {
      if (node.type === 'Literal' && typeof node.value === 'string') return node.value;
      if (node.type === 'TemplateLiteral') return node.quasis.map((q) => q.value.cooked).join('');
      return null;
    };
    return {
      JSXText(node) {
        if (words(node.value)) report(node, node.value);
      },
      JSXExpressionContainer(node) {
        if (node.parent.type === 'JSXAttribute') return;
        const text = literalText(node.expression);
        if (text !== null && words(text)) report(node, text);
      },
      JSXAttribute(node) {
        const name = typeof node.name.name === 'string' ? node.name.name : '';
        if (!VISIBLE.has(name) || !node.value) return;
        const value =
          node.value.type === 'JSXExpressionContainer' ? node.value.expression : node.value;
        const text = literalText(value);
        if (text !== null && words(text)) report(node, text);
      },
    };
  },
};
