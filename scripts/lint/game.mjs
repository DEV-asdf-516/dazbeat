function onShutdown(identifier, sourceCode) {
  const member = identifier.parent;
  return (
    member.type === 'MemberExpression' &&
    member.property.name === 'close' &&
    member.parent.type === 'CallExpression' &&
    member.parent.callee === member &&
    sourceCode.getAncestors(member).some((call) => {
      if (call.type !== 'CallExpression' || !['on', 'once'].includes(call.callee.property?.name))
        return false;
      const event = call.arguments[0];
      return event?.property?.name === 'SHUTDOWN' || event?.value === 'shutdown';
    })
  );
}

export const sceneLifetime = {
  meta: { type: 'problem', schema: [] },
  create(context) {
    const { sourceCode } = context;
    return {
      "NewExpression[callee.name=/Controller$/][callee.name!='AbortController']"(node) {
        const [controller] = sourceCode.getDeclaredVariables(node.parent);
        if (!controller?.references.some((ref) => onShutdown(ref.identifier, sourceCode))) {
          context.report({ node, message: 'Close the controller on scene SHUTDOWN.' });
        }
      },
    };
  },
};

const joinedTests = (node) =>
  node.type === 'LogicalExpression' && node.operator === '&&'
    ? [...joinedTests(node.left), ...joinedTests(node.right)]
    : [node];

// 닫힘 확인을 다른 조건과 묶고 아래로 계속 가면 뒤에서 닫혔는지를 다시 물어야 한다.
export const openGuard = {
  meta: { type: 'suggestion', schema: [] },
  create(context) {
    const { sourceCode } = context;
    const isReadFromThis = (identifier, names) => {
      const reference = sourceCode
        .getScope(identifier)
        .references.find((ref) => ref.identifier === identifier);
      const init = reference?.resolved?.defs[0]?.node.init;
      return init?.type === 'ThisExpression'
        ? names.includes(identifier.name)
        : init?.type === 'MemberExpression' &&
            init.object.type === 'ThisExpression' &&
            names.includes(init.property.name);
    };
    const isOpenTest = ({ type, operator, left, right }) =>
      type === 'BinaryExpression' &&
      left.type === 'MemberExpression' &&
      left.property.name === 'kind' &&
      left.object.type === 'Identifier' &&
      ((operator === '===' && ['open', 'loaded'].includes(right.value)) ||
        (operator === '!==' && ['closed', 'notLoaded'].includes(right.value))) &&
      isReadFromThis(left.object, ['state', 'current', 'loaded']);
    return {
      "IfStatement[test.type='LogicalExpression'][test.operator='&&']"(node) {
        const { parent } = node;
        const isLast =
          parent.type === 'BlockStatement' &&
          parent.body.at(-1) === node &&
          /Function/.test(parent.parent.type);
        if (isLast) return;
        const guard = joinedTests(node.test).find(isOpenTest);
        if (guard !== undefined) {
          context.report({
            node: guard,
            message:
              'Return early when the state is not open or loaded instead of joining it with &&.',
          });
        }
      },
    };
  },
};

export const gameBoundaries = {
  meta: { type: 'problem', schema: [] },
  create(context) {
    const { filename, sourceCode } = context;
    const isState = filename.includes('/state/');
    const isScene = filename.endsWith('Scene.ts');
    const { getTypeAtLocation } = sourceCode.parserServices;
    return {
      CallExpression(node) {
        const callee = node.callee;
        const name = callee.name ?? callee.property?.name;
        if (name === 'graphics' && callee.object?.property?.name === 'make') {
          const [options, add] = node.arguments;
          const flag = options?.properties?.find(
            (prop) => (prop.key?.name ?? prop.key?.value) === 'add',
          );
          if ((add ?? flag?.value)?.value !== false) {
            context.report({
              node,
              message: 'Keep Graphics off the display list with make.graphics(options, false).',
            });
          }
        }
        if (!isState && name === 'filterChangedRegions') {
          context.report({ node, message: 'Select changed regions in state/.' });
        }
        if (filename.endsWith('/ConfirmDialog.ts') && name === 'createCloseIconButton') {
          context.report({ node, message: 'Use the bottom buttons to dismiss ConfirmDialog.' });
        }
        if (callee.type !== 'MemberExpression' || !name) return;
        if (
          !isScene &&
          name === 't' &&
          getTypeAtLocation(callee.object)
            .getProperty(name)
            ?.declarations?.some((decl) => decl.getSourceFile().fileName.includes('/i18next/'))
        ) {
          context.report({ node, message: 'Translate in the Scene and pass text to the widget.' });
        }
        if (
          isState &&
          getTypeAtLocation(callee.object)
            .getProperty(name)
            ?.declarations?.some((decl) =>
              /\/src\/(?:audio\/|backend\/|storage\/LocalSave\.ts|game\/.*Controller\.ts)/.test(
                decl.getSourceFile().fileName,
              ),
            )
        ) {
          context.report({
            node,
            message:
              'Call the injected I/O object in the Controller and pass the result to state/.',
          });
        }
      },
      "Property[key.name='render'] > :function"(node) {
        if (!isScene || node.params.length !== 2) return;
        if (node.params[0].type === 'ObjectPattern') {
          context.report({
            node: node.params[0],
            message:
              'Pass the previous state to the state module without reading its fields in the Scene.',
          });
          return;
        }
        const previous = sourceCode
          .getDeclaredVariables(node)
          .find((variable) => variable.name === node.params[0].name);
        for (const ref of previous?.references ?? []) {
          if (
            ref.identifier.parent.type === 'MemberExpression' &&
            ref.identifier.parent.object === ref.identifier
          ) {
            context.report({
              node: ref.identifier,
              message:
                'Pass the previous state to the state module without reading its fields in the Scene.',
            });
          }
        }
      },
    };
  },
};
