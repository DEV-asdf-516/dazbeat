// conventions.md 3장의 씬·위젯 규칙. Phaser 를 import 하는 파일은 화면 state 를 비교하거나 따로 갖거나
// 고치지 않고, state 모듈이 비교해 돌려준 값으로 그리기만 한다.
const COMPARISON_NAMES = new Set(['isShallowEqual', 'filterChangedRegions']);

function isPhaserScene(node) {
  const { superClass } = node;
  return (
    superClass?.type === 'MemberExpression' &&
    superClass.object.type === 'Identifier' &&
    superClass.object.name === 'Phaser' &&
    superClass.property.type === 'Identifier' &&
    superClass.property.name === 'Scene'
  );
}

function getDeclarationFileNames(symbol) {
  return (symbol?.getDeclarations() ?? []).map((declaration) =>
    declaration.getSourceFile().fileName.split('\\').join('/'),
  );
}

// state 폴더가 선언한 타입의 값은 화면 state 다. union 은 구성원 중 하나라도 그러면 화면 state 다.
function isStateType(type) {
  const members = type.isUnion() ? type.types : [type];
  return members.some((member) =>
    getDeclarationFileNames(member.aliasSymbol ?? member.getSymbol()).some(
      (fileName) => fileName.includes('/state/') && !fileName.includes('/node_modules/'),
    ),
  );
}

export const paintOnly = {
  meta: {
    type: 'problem',
    schema: [],
  },
  create(context) {
    const { sourceCode } = context;
    const hasPhaserImport = sourceCode.ast.body.some(
      (node) => node.type === 'ImportDeclaration' && node.source.value.split('/')[0] === 'phaser',
    );
    if (!hasPhaserImport) {
      return {};
    }
    const services = sourceCode.parserServices;
    const checker = services.program.getTypeChecker();
    const getType = (node) => checker.getTypeAtLocation(services.esTreeNodeToTSNodeMap.get(node));
    const checkTarget = (node, target) => {
      if (target.type !== 'MemberExpression') {
        return;
      }
      for (let object = target.object; ; object = object.object) {
        if (isStateType(getType(object))) {
          context.report({
            node,
            message:
              'Do not write fields of screen state; return a new state from the state module.',
          });
          return;
        }
        if (object.type !== 'MemberExpression') {
          return;
        }
      }
    };
    const checkField = (node, isReadonly, typed) => {
      const classBody = sourceCode
        .getAncestors(node)
        .findLast((ancestor) => ancestor.type === 'ClassBody');
      if (
        classBody === undefined ||
        isPhaserScene(classBody.parent) ||
        isReadonly ||
        !isStateType(getType(typed))
      ) {
        return;
      }
      context.report({
        node,
        message: 'Widgets must not keep screen state values; draw from the values passed in.',
      });
    };
    return {
      CallExpression: (node) => {
        const name = getType(node.callee).getSymbol()?.getName();
        if (
          COMPARISON_NAMES.has(name) &&
          node.arguments.some((argument) => isStateType(getType(argument)))
        ) {
          context.report({
            node,
            message: `Compare state in the screen state module instead of calling ${name}.`,
          });
        }
      },
      PropertyDefinition: (node) => checkField(node, node.readonly === true, node.key),
      TSParameterProperty: (node) =>
        checkField(
          node,
          node.readonly,
          node.parameter.type === 'AssignmentPattern' ? node.parameter.left : node.parameter,
        ),
      AssignmentExpression: (node) => checkTarget(node, node.left),
      UpdateExpression: (node) => checkTarget(node, node.argument),
    };
  },
};
