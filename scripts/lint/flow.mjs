import ts from 'typescript';

export const nestedTry = {
  meta: {
    type: 'suggestion',
    schema: [],
    messages: {
      nested:
        'Do not nest try statements in one function; let the outer catch handle it or split the step into its own function.',
    },
  },
  create(context) {
    const isFunction = (node) =>
      node.type === 'FunctionDeclaration' ||
      node.type === 'FunctionExpression' ||
      node.type === 'ArrowFunctionExpression';
    return {
      TryStatement(node) {
        for (
          let parent = node.parent;
          parent !== null && !isFunction(parent);
          parent = parent.parent
        ) {
          if (parent.type === 'TryStatement') {
            context.report({ node, messageId: 'nested' });
            return;
          }
        }
      },
    };
  },
};

export const siblingTry = {
  meta: {
    type: 'suggestion',
    schema: [],
    messages: {
      sibling:
        'Do not split one flow into consecutive try statements; keep one try and branch on the error type in its catch.',
    },
  },
  create(context) {
    const reportLaterTries = (statements) => {
      const tries = statements.filter((statement) => statement.type === 'TryStatement');
      for (const node of tries.slice(1)) {
        context.report({ node, messageId: 'sibling' });
      }
    };
    return {
      BlockStatement: (node) => reportLaterTries(node.body),
      Program: (node) => reportLaterTries(node.body),
      SwitchCase: (node) => reportLaterTries(node.consequent),
    };
  },
};

const BOUND_OF_OPERATOR = {
  '>=': { left: 'lowerInclusive', right: 'upperInclusive' },
  '>': { left: 'lowerExclusive', right: 'upperExclusive' },
  '<=': { left: 'upperInclusive', right: 'lowerInclusive' },
  '<': { left: 'upperExclusive', right: 'lowerExclusive' },
};

export const manualRange = {
  meta: {
    type: 'suggestion',
    schema: [],
    messages: {
      manual: 'Use isInRange from src/range.ts for {{name}}.',
    },
  },
  create(context) {
    const collect = (node, operator) =>
      node.type === 'LogicalExpression' && node.operator === operator
        ? [...collect(node.left, operator), ...collect(node.right, operator)]
        : [node];
    const readBounds = (node) => {
      if (node.type !== 'BinaryExpression') {
        return [];
      }
      const text = (side) => {
        if (side.type === 'MemberExpression' && !side.computed && side.property.name === 'length') {
          return context.sourceCode.getText(side.object);
        }
        if (
          side.type === 'CallExpression' &&
          side.callee.name === 'countUnicodeCodePoints' &&
          side.arguments.length === 1
        ) {
          return context.sourceCode.getText(side.arguments[0]);
        }
        return context.sourceCode.getText(side);
      };
      if (node.operator === '===' && node.right.type === 'Literal' && node.right.value === 0) {
        return [{ name: text(node.left), bound: 'zero' }];
      }
      const bounds = BOUND_OF_OPERATOR[node.operator];
      return bounds === undefined
        ? []
        : [
            { name: text(node.left), bound: bounds.left },
            { name: text(node.right), bound: bounds.right },
          ];
    };
    const hasPair = (bounds, name, first, second) =>
      [first, second].every((bound) =>
        bounds.some((entry) => entry.name === name && entry.bound === bound),
      );
    return {
      LogicalExpression(node) {
        if (node.parent.type === 'LogicalExpression' && node.parent.operator === node.operator) {
          return;
        }
        const bounds = collect(node, node.operator).flatMap(readBounds);
        const names = new Set(bounds.map(({ name }) => name));
        const manualName = [...names].find((name) =>
          node.operator === '&&'
            ? hasPair(bounds, name, 'lowerInclusive', 'upperInclusive')
            : hasPair(bounds, name, 'upperExclusive', 'lowerExclusive') ||
              hasPair(bounds, name, 'zero', 'lowerExclusive'),
        );
        if (manualName !== undefined) {
          context.report({ node, messageId: 'manual', data: { name: manualName } });
        }
      },
    };
  },
};

const LITERAL_FLAGS =
  ts.TypeFlags.StringLiteral | ts.TypeFlags.NumberLiteral | ts.TypeFlags.BooleanLiteral;

// 닫혔는지는 타입으로 알 수 없어, 늘어날 union 은 eslint-disable 에 이유를 적어 switch 로 둔다.
export const twoWaySwitch = {
  meta: {
    type: 'suggestion',
    schema: [],
    messages: {
      twoWay:
        'Branch on a two-value union with if-else or a ternary. If the union will grow, disable this line with the reason.',
    },
  },
  create(context) {
    const services = context.sourceCode.parserServices;
    const checker = services.program.getTypeChecker();
    return {
      SwitchStatement(node) {
        const type = checker.getTypeAtLocation(
          services.esTreeNodeToTSNodeMap.get(node.discriminant),
        );
        if (
          type.isUnion() &&
          type.types.length === 2 &&
          type.types.every((member) => (member.flags & LITERAL_FLAGS) !== 0)
        ) {
          context.report({
            node: node.discriminant,
            messageId: 'twoWay',
          });
        }
      },
    };
  },
};

// 테스트에서 arr[i]?.resolve() 나 arr[i]?.() 처럼 결과를 버리는 선택 호출은 대상이 없어도 조용히 지나간다.
export const requiredTestCall = {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      skipped: 'Read the element with requireDefined so a missing target fails the test.',
    },
  },
  create(context) {
    return {
      'ExpressionStatement > ChainExpression > CallExpression, ExpressionStatement > AwaitExpression > ChainExpression > CallExpression':
        (node) => {
          const { callee } = node;
          const element = node.optional ? callee : callee.optional && callee.object;
          if (
            callee.type === 'MemberExpression' &&
            element.type === 'MemberExpression' &&
            element.computed
          ) {
            context.report({
              node,
              messageId: 'skipped',
            });
          }
        },
    };
  },
};
