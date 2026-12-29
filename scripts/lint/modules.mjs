import { basename, relative, resolve } from 'node:path';

export const isScreen = (folder) => !['app', 'celestial', 'ui'].includes(folder);

export const moduleLayout = {
  meta: { type: 'problem', schema: [] },
  create(context) {
    const path = relative(resolve(import.meta.dirname, '../..'), context.filename).replaceAll(
      '\\',
      '/',
    );
    const name = basename(path, '.ts');
    const parts = path.split('/');
    return {
      Program(node) {
        const exports = node.body
          .filter((item) => item.type === 'ExportNamedDeclaration')
          .map((item) => item.declaration)
          .filter(Boolean);
        const classes = exports.filter(
          (item) => item.type === 'ClassDeclaration' && item.superClass?.name !== 'Error',
        );
        const hasFunction = exports.some(
          (item) =>
            item.type === 'FunctionDeclaration' ||
            (item.type === 'VariableDeclaration' &&
              item.declarations.some((decl) =>
                ['ArrowFunctionExpression', 'FunctionExpression'].includes(decl.init?.type),
              )),
        );
        if (parts[1] === 'game' && isScreen(parts[2])) {
          if (parts.length === 4) {
            const screenClass = classes.find((item) => item.id.name === name);
            if (!screenClass || !/(Scene|Controller)$/.test(name)) {
              context.report({
                node,
                message:
                  'Only a Scene or Controller belongs at the root of a screen. Use state/ or view/.',
              });
            } else if (name.endsWith('Controller')) {
              const contracts = node.body
                .map((item) => item.declaration ?? item)
                .filter((item) => item.type === 'TSInterfaceDeclaration');
              if (!contracts.some((item) => item.id.name.endsWith('Screen'))) {
                context.report({
                  node: screenClass,
                  message:
                    'Define the screen contract as a Screen interface in the Controller module.',
                });
              }
            }
          } else if (!['state', 'view'].includes(parts[3])) {
            context.report({ node, message: 'Put screen modules in state/ or view/.' });
          }
        }
        if (classes.length && !hasFunction && !/^[A-Z][a-zA-Z0-9]*$/.test(name)) {
          context.report({ node, message: 'Name class modules in PascalCase.' });
        }
        if (!classes.length && hasFunction && !/^[a-z][a-zA-Z0-9]*$/.test(name)) {
          context.report({ node, message: 'Name function modules in camelCase.' });
        }
      },
    };
  },
};

export const directiveReason = {
  meta: { type: 'problem', schema: [] },
  create(context) {
    return {
      Program() {
        for (const comment of context.sourceCode.getAllComments()) {
          const text = comment.value.trim();
          if (/^TODO[\s:.-]*$/i.test(text)) {
            context.report({ loc: comment.loc, message: 'Give TODO a concrete condition.' });
          }
          if (
            /^eslint-disable(?:-next-line|-line)?\b/.test(text) &&
            !/^eslint-disable(?:-next-line|-line)?\s+[^\s-][^\n]*?\s+--\s+.*[가-힣]/s.test(text)
          ) {
            context.report({
              loc: comment.loc,
              message: 'Name the disabled rule and give its reason in Korean after --.',
            });
          }
        }
      },
    };
  },
};
