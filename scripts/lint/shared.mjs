import ts from 'typescript';

const nameOf = (node) => node?.name ?? node?.property?.name ?? node?.property?.value;
const isTime = (node) => /(?:Ms|_MS)$/.test(nameOf(node));
const isInstant = (node) =>
  isTime(node) && !/(?:offset|delay|duration|interval|gap|length)_?ms$/i.test(nameOf(node));
const isMath = (node, method) =>
  node.type === 'CallExpression' &&
  node.callee.object?.name === 'Math' &&
  nameOf(node.callee) === method;

function isFieldComparison(node, getType) {
  const fields = new Set();
  let first;
  let second;
  function matches(test) {
    if (test.operator === '&&') return matches(test.left) && matches(test.right);
    const { left, right } = test;
    if (
      test.operator !== '===' ||
      left.type !== 'MemberExpression' ||
      right.type !== 'MemberExpression' ||
      left.computed ||
      right.computed ||
      left.object.type !== 'Identifier' ||
      right.object.type !== 'Identifier' ||
      left.property.name !== right.property.name
    )
      return false;
    first ??= left.object;
    second ??= right.object;
    fields.add(left.property.name);
    return left.object.name === first.name && right.object.name === second.name;
  }
  if (!matches(node) || fields.size < 2 || first.name === second.name) return false;
  const type = getType(first);
  if (type !== getType(second) || type.getStringIndexType()) return false;
  const properties = type.getProperties();
  return (
    properties.length === fields.size &&
    properties.every((p) => fields.has(p.name) && p.declarations?.every(ts.isPropertySignature))
  );
}

function isInterpolation(node, text) {
  if (node.operator !== '+') return false;
  const { left, right } = node;
  if (right.operator !== '*') return false;
  const difference = right.left.operator === '-' ? right.left : right.right;
  return (
    difference.type === 'BinaryExpression' &&
    difference.operator === '-' &&
    ['Identifier', 'MemberExpression'].includes(left.type) &&
    text(left) === text(difference.right)
  );
}

function durationHelper(node) {
  const { left, right, operator } = node;
  if (!['<=', '>=', '<', '>'].includes(operator)) return;
  const [difference, bound] = left.operator === '-' ? [left, right] : [right, left];
  if (
    difference.operator !== '-' ||
    !isInstant(difference.left) ||
    !isInstant(difference.right) ||
    !(isTime(bound) || typeof bound.value === 'number')
  )
    return;
  return (difference === left) === ['>=', '<'].includes(operator) ? 'hasElapsed' : 'isWithin';
}

const isDuration = (node) => {
  const name = nameOf(node.type === 'CallExpression' ? node.callee : node);
  return /(?:Ms|_MS)$/.test(name) && !/offset_?ms$/i.test(name);
};

function deadlineHelper(node) {
  const { left, right, operator } = node;
  if (!['<=', '>=', '<', '>'].includes(operator)) return;
  const [sum, instant] = left.operator === '+' ? [left, right] : [right, left];
  if (
    sum.operator !== '+' ||
    !isInstant(instant) ||
    !(
      (isInstant(sum.left) && isDuration(sum.right)) ||
      (isInstant(sum.right) && isDuration(sum.left))
    )
  )
    return;
  return (sum === right) === ['>=', '<'].includes(operator) ? 'hasElapsed' : 'isWithin';
}

function isSquare({ operator, left, right }, text) {
  if (operator !== '*' || !['Identifier', 'MemberExpression'].includes(right.type)) return false;
  const factor = left.operator === '*' ? left.right : left;
  return text(factor) === text(right);
}

export const sharedHelpers = {
  meta: { type: 'suggestion', schema: [] },
  create(context) {
    const { sourceCode, filename } = context;
    const { getTypeAtLocation } = sourceCode.parserServices;
    const use = (node, helper) =>
      context.report({ node, message: 'Use ' + helper + ' from src/.' });
    const inRange = filename.endsWith('/src/range.ts');
    return {
      "CallExpression[callee.object.name='Math']"(node) {
        if (inRange) return;
        const [value, inner] = node.arguments;
        if (isMath(node, 'abs') && value?.type === 'BinaryExpression' && value.operator === '-')
          use(node, 'getDistance');
        if (
          isMath(node, 'max') &&
          node.arguments.length === 2 &&
          typeof value.value === 'number' &&
          isMath(inner, 'min') &&
          inner.arguments.length === 2 &&
          inner.arguments.some((arg) => typeof arg.value === 'number' && arg.value >= value.value)
        )
          use(node, 'clamp');
        if (
          isMath(node, 'min') &&
          node.arguments.length === 2 &&
          node.arguments.some((value) => isMath(value, 'max') && value.arguments.length === 2)
        ) {
          use(node, 'clamp');
        }
      },
      "LogicalExpression[operator='&&']"(node) {
        if (node.parent.operator !== '&&' && isFieldComparison(node, getTypeAtLocation))
          use(node, 'isShallowEqual');
      },
      BinaryExpression(node) {
        if (!inRange && isInterpolation(node, (part) => sourceCode.getText(part)))
          use(node, 'lerp');
        if (!filename.endsWith('/src/time.ts')) {
          const helper = durationHelper(node) ?? deadlineHelper(node);
          if (helper) use(node, helper);
        }
        if (isSquare(node, (part) => sourceCode.getText(part)))
          context.report({ node, message: 'Write a square as x ** 2.' });
      },
      "CallExpression[callee.object.name='Array'][callee.property.name='from'][arguments.length=1]"(
        node,
      ) {
        if (filename.endsWith('/src/codePoints.ts') || node.parent.type !== 'MemberExpression')
          return;
        const member = nameOf(node.parent);
        const slice = node.parent.parent;
        const join = slice.parent?.parent;
        if (
          !['length', 'slice'].includes(member) ||
          !(getTypeAtLocation(node.arguments[0]).flags & ts.TypeFlags.StringLike)
        )
          return;
        if (member === 'length') use(node, 'countUnicodeCodePoints');
        if (
          member === 'slice' &&
          slice.arguments?.[0]?.value === 0 &&
          slice.arguments.length === 2 &&
          nameOf(join?.callee) === 'join' &&
          join.arguments[0]?.value === ''
        ) {
          use(node, 'truncateUnicodeCodePoints');
        }
      },
      "UnaryExpression[operator='typeof']"(node) {
        if (filename.endsWith('/src/typeGuards.ts') || node.parent.type !== 'BinaryExpression')
          return;
        const expected = node.parent.left === node ? node.parent.right : node.parent.left;
        const helper = {
          string: 'isString',
          boolean: 'isBoolean',
          number: 'isFiniteNumber',
          object: 'isRecord',
        }[expected.value];
        if (
          helper &&
          getTypeAtLocation(node.argument).flags & (ts.TypeFlags.Unknown | ts.TypeFlags.Any)
        ) {
          use(node, helper);
        }
      },
      "CallExpression[callee.object.name='JSON'][callee.property.name='parse']"(node) {
        if (!filename.endsWith('/src/json.ts')) use(node, 'parseJson');
      },
    };
  },
};

function isStatus(node) {
  return /^(?:status|statusCode|httpStatus)$/.test(nameOf(node));
}

export const boundaryLiterals = {
  meta: { type: 'problem', schema: [] },
  create(context) {
    const checkAsset = (node, text) => {
      if (!text?.startsWith('/assets/')) return;
      for (let item = node.parent; item; item = item.parent) {
        if (item.type === 'CallExpression' && nameOf(item.callee) === 'publicAssetUrl') return;
        if (!['BinaryExpression', 'TemplateLiteral', 'ConditionalExpression'].includes(item.type))
          break;
      }
      context.report({ node, message: 'Pass public asset paths through publicAssetUrl.' });
    };
    return {
      Literal(node) {
        if (typeof node.value === 'string') {
          checkAsset(node, node.value);
          return;
        }
        if (!Number.isInteger(node.value) || node.value < 100 || node.value > 599) return;
        const p = node.parent;
        if (
          (p.type === 'Property' && isStatus(p.key)) ||
          (p.type === 'BinaryExpression' &&
            ['===', '!==', '>=', '<=', '<', '>'].includes(p.operator) &&
            (isStatus(p.left) || isStatus(p.right))) ||
          (p.type === 'AssignmentExpression' && isStatus(p.left)) ||
          (p.type === 'VariableDeclarator' && isStatus(p.id)) ||
          (p.type === 'SwitchCase' && isStatus(p.parent.discriminant)) ||
          (p.type === 'CallExpression' &&
            p.arguments[0] === node &&
            ['json', 'noContent', 'fail'].includes(nameOf(p.callee))) ||
          (p.type === 'NewExpression' && p.callee.name === 'ApiError' && p.arguments[0] === node)
        ) {
          context.report({ node, message: 'Use HTTP_STATUS instead of a numeric status code.' });
        }
      },
      TemplateLiteral(node) {
        checkAsset(node, node.quasis[0].value.cooked);
      },
    };
  },
};
