import ts from 'typescript';

const method = (node) => node.callee.name ?? node.callee.property?.name;
const property = (object, name) =>
  object?.properties?.find((item) => (item.key?.name ?? item.key?.value) === name)?.value;
const isFunction = (node) =>
  ['FunctionExpression', 'FunctionDeclaration', 'ArrowFunctionExpression'].includes(node.type);

function checkErrorCode(context, node) {
  if (typeof node?.value === 'string' && !/^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/.test(node.value)) {
    context.report({ node, message: 'Use snake_case for rejection codes.' });
  }
}

export const pocketBaseFlows = {
  meta: { type: 'problem', schema: [] },
  create(context) {
    const hook = context.filename.endsWith('.js');
    const repository = context.filename.endsWith('/repository.ts');
    const { sourceCode } = context;
    const report = (node, message) => context.report({ node, message });
    return {
      "ClassDeclaration[superClass.name='Error']"(node) {
        if (context.filename.endsWith('/dto.ts') && !/^Invalid[A-Z]\w*Error$/.test(node.id?.name)) {
          report(node, 'Name a parsing error Invalid<Thing>Error.');
        }
      },
      'CallExpression[callee.name=/^(save|delete)[A-Z]/]'(node) {
        if (!/\/service[./]/.test(context.filename)) return;
        const owner = sourceCode
          .getAncestors(node)
          .find((item) => item.type === 'FunctionDeclaration');
        if (!/^(check|decide|fill|get)[A-Z]/.test(owner?.id?.name)) return;
        const target = sourceCode.parserServices.getTypeAtLocation(node.callee).getSymbol();
        if (
          target?.declarations?.some((decl) =>
            decl.getSourceFile().fileName.endsWith('/repository.ts'),
          )
        ) {
          report(node, 'Use a write service verb for a service that saves or deletes records.');
        }
      },
      'CallExpression[callee.property.name=/^(get|getString|getBool|getInt|getFloat|getDateTime|set)$/]'(
        node,
      ) {
        const receiver = node.callee.object;
        if (
          (/^get[A-Z]/.test(method(node)) ||
            ['record', 'auth'].includes(receiver.name ?? receiver.property?.name)) &&
          typeof node.arguments[0]?.value === 'string'
        ) {
          report(node, 'Access record fields with getField or setField and a generated field.');
        }
      },
      "Property[key.name='code']"(node) {
        checkErrorCode(context, node.value);
      },
      'VariableDeclarator[id.name=/_REJECTIONS$/] > ObjectExpression > Property'(node) {
        if (node.computed) return;
        const code = node.key.name ?? node.key.value;
        if (!/^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/.test(code)) {
          report(node.key, 'Use snake_case for rejection codes.');
        }
      },
      "CallExpression[callee.name='createContext']"(node) {
        const ancestors = sourceCode.getAncestors(node);
        if (!ancestors.some(isFunction) || (hook && node.parent.type !== 'CallExpression')) {
          report(node, 'Create a fresh context at the call site, inside the handler or service.');
        }
        const tx = ancestors.findLast(
          (ancestor) =>
            isFunction(ancestor) &&
            ancestor.parent.type === 'CallExpression' &&
            method(ancestor.parent) === 'runInTransaction',
        );
        if (
          tx &&
          (tx.params[0]?.name !== node.arguments[0]?.name ||
            node.arguments[0]?.type !== 'Identifier')
        ) {
          report(node, 'Create the transaction context from the transaction app.');
        }
      },
      "CallExpression[callee.property.name='runInTransaction']:not(:has(CallExpression[callee.property.name='next']))"(
        node,
      ) {
        if (hook) report(node, 'Only a transaction enclosing e.next() belongs in a hook.');
      },
      "CallExpression[callee.name='fail']"(node) {
        if (hook) checkErrorCode(context, node.arguments[1]);
      },
      "CallExpression[callee.property.name='json']"(node) {
        if (!hook) return;
        const body = node.arguments[1];
        const fail = sourceCode
          .getAncestors(node)
          .some((item) => item.type === 'VariableDeclarator' && item.id.name === 'fail');
        if (
          fail &&
          (!['status', 'code', 'message'].every((name) => property(body, name)?.name === name) ||
            node.arguments[0]?.name !== 'status' ||
            body.properties.length !== 3)
        ) {
          report(node, 'Return e.json(status, { status, code, message }) from fail.');
        }
      },
      'CallExpression[callee.property.name=/^(offset|fetchPage|getList)$/]'(node) {
        if (repository) report(node, 'Use keyset pagination instead of page numbers or offsets.');
      },
      "CallExpression[callee.object.property.name='records']"(node) {
        const action = method(node);
        if (!repository) return;
        if (action === 'findById')
          report(node, 'Use findByIds(collection, [id])[0] for an optional record.');
        if (['findByIds', 'findAll'].includes(action) && node.parent.property?.value === 0) {
          const fn = sourceCode.getAncestors(node).findLast(isFunction);
          if (!/^find[A-Z]\w*Record$/.test(fn?.id?.name ?? fn?.parent.id?.name)) {
            report(node, 'Load the record once in a find<Thing>Record repository function.');
          }
        }
        if (action !== 'create' && action !== 'update') return;
        const options = node.arguments[action === 'create' ? 2 : 3];
        const returning = property(options, 'returning')?.value;
        if (node.parent.type === 'ExpressionStatement' && returning !== 'none') {
          report(node, "Skip unused records with { returning: 'none' }.");
        }
        if (
          node.parent.type === 'MemberExpression' &&
          ['id', 'created', 'updated'].includes(node.parent.property.name) &&
          returning !== 'native'
        ) {
          report(node, "Read the saved id or date with { returning: 'native' }.");
        }
      },
      'CallExpression[callee.name=/^(getField|setField|readRecordField|readRecordDateMs)$/]'(node) {
        if (typeof node.arguments[1]?.value === 'string')
          report(node, 'Use a generated schema field.');
      },
      'ObjectExpression > SpreadElement'(node) {
        const loop = sourceCode
          .getAncestors(node)
          .findLast(
            (item) =>
              isFunction(item) ||
              [
                'ForOfStatement',
                'ForInStatement',
                'ForStatement',
                'WhileStatement',
                'DoWhileStatement',
              ].includes(item.type),
          );
        if (
          loop &&
          (!isFunction(loop) ||
            (loop.parent.type === 'CallExpression' &&
              ['map', 'flatMap', 'forEach', 'reduce'].includes(method(loop.parent))))
        ) {
          report(node, 'Build per-row JSVM objects with explicit fields or Object.assign.');
        }
      },
    };
  },
};

export const sdkAccess = {
  meta: { type: 'problem', schema: [] },
  create(context) {
    const { getTypeAtLocation } = context.sourceCode.parserServices;
    return {
      'MemberExpression[property.name=/^(collection|files)$/]'(node) {
        const symbol = getTypeAtLocation(node.object).getProperty(node.property.name);
        if (
          symbol?.declarations?.some((decl) =>
            decl.getSourceFile().fileName.includes('/node_modules/pocketbase/'),
          )
        ) {
          context.report({
            node,
            message: 'Use createRecords, createAuth or createFiles from pb-query/sdk.',
          });
        }
      },
    };
  },
};

export const repositoryQueries = {
  meta: { type: 'problem', schema: [] },
  create(context) {
    const report = (node, message) => context.report({ node, message });
    return {
      "CallExpression[callee.property.name='select'][arguments.length=1]"(node) {
        if (node.callee.object.property?.name !== 'db') return;
        const [column] = node.arguments;
        if (column.type !== 'CallExpression') return;
        const count = method(column) === 'as' ? column.callee.object : column;
        if (count.type !== 'CallExpression' || method(count) !== 'count') return;
        let terminal = node;
        while (
          terminal.parent.type === 'MemberExpression' &&
          terminal.parent.parent.type === 'CallExpression'
        ) {
          terminal = terminal.parent.parent;
          if (method(terminal) === 'groupBy') return;
        }
        if (
          count.arguments[0]?.property?.name !== 'id' ||
          count === column ||
          column.arguments[0]?.value !== 'total' ||
          ['fetchFirst', 'fetch', 'fetchAll'].includes(method(terminal))
        ) {
          report(
            node,
            "Read a count with select(count(Collection.id).as('total')) and fetchOne().",
          );
        }
      },
      "CallExpression[callee.object.name='fn'][callee.property.name=/^(substr|substring|cast|date|time|datetime|strftime|printf|format|trim|ltrim|rtrim)$/]"(
        node,
      ) {
        report(node, 'Convert and format values after fetching the rows.');
      },
      "CallExpression[callee.object.name='Date'][callee.property.name='parse'], NewExpression[callee.name='Date'][arguments.length=1]"(
        node,
      ) {
        if (
          node.type === 'CallExpression' ||
          context.sourceCode.parserServices.getTypeAtLocation(node.arguments[0]).flags &
            ts.TypeFlags.StringLike
        ) {
          report(node, 'Read database timestamps with parseDbDate.');
        }
      },
      "TaggedTemplateExpression[tag.name='sql']"(node) {
        const sql = node.quasi.quasis.map((q) => q.value.raw).join(' ');
        if (
          !/\b(?:LIKE\b[\s\S]*\bESCAPE|IS)\b/i.test(sql) ||
          /\b(?:SELECT|WHERE|AND|OR|JOIN|ORDER|LIMIT|OFFSET|GROUP)\b/i.test(sql)
        ) {
          report(
            node,
            'Use pb-query operators. A SQL template may express only one LIKE ... ESCAPE or IS condition.',
          );
        }
      },
      'CallExpression[callee.property.name=/^(where|andWhere|orWhere|having|select|orderBy|groupBy|from)$/]'(
        node,
      ) {
        for (const arg of node.arguments) {
          if (
            typeof arg.value === 'string' ||
            arg.type === 'TemplateLiteral' ||
            (arg.type === 'CallExpression' && method(arg) === 'compileFilter')
          ) {
            report(
              arg,
              'Use generated fields and SQL expressions, not raw strings or record filters.',
            );
          }
        }
      },
    };
  },
};
