import ts from 'typescript';

export const modelShape = {
  meta: { type: 'problem', schema: [] },
  create(context) {
    const { getTypeAtLocation, program, esTreeNodeToTSNodeMap } = context.sourceCode.parserServices;
    const checker = program.getTypeChecker();
    return {
      ':matches(Program > VariableDeclaration, Program > ExportNamedDeclaration > VariableDeclaration) > VariableDeclarator > NewExpression'(
        node,
      ) {
        if (context.filename.endsWith('/src/main.ts')) return;
        const declarations = getTypeAtLocation(node).getSymbol()?.declarations ?? [];
        if (
          declarations.some(
            (decl) => ts.isClassDeclaration(decl) && !decl.getSourceFile().isDeclarationFile,
          )
        ) {
          context.report({
            node,
            message: 'Construct application instances at the composition root.',
          });
        }
      },
      "NewExpression[callee.name='Date'][arguments.length=0], CallExpression[callee.name='Date']"(
        node,
      ) {
        if (
          /\/src\/(?:[^/]+\.ts|(?:data|rhythm)\/|i18n\/language\.ts|game\/.*\/state\/)/.test(
            context.filename,
          ) &&
          !context.filename.endsWith('/src/main.ts')
        ) {
          context.report({ node, message: 'Pass the current time to pure modules.' });
        }
      },
      "VariableDeclarator[id.type='Identifier'][init.type='CallExpression']"(node) {
        const { callee } = node.init;
        const method = callee.property?.name;
        if (
          method === 'now' &&
          callee.object?.name === 'Date' &&
          !/(?:AtMs|_AT_MS)$/.test(node.id.name)
        ) {
          context.report({
            node: node.id,
            message: 'Use an AtMs suffix for wall-clock timestamps.',
          });
        }
        if (
          ['getRenderTimeMs', 'getJudgmentTimeMs'].includes(method) &&
          !/(?:TimeMs|_TIME_MS)$/.test(node.id.name) &&
          getTypeAtLocation(callee)
            .getSymbol()
            ?.declarations?.some((decl) =>
              decl.getSourceFile().fileName.endsWith('/audio/RhythmClock.ts'),
            )
        ) {
          context.report({ node: node.id, message: 'Use a TimeMs suffix for song positions.' });
        }
      },
      'FunctionDeclaration, ArrowFunctionExpression, FunctionExpression'(node) {
        if (!/\/(?:src\/backend|pocketbase\/lib)\//.test(context.filename)) return;
        const name = node.id?.name ?? node.parent.id?.name;
        if (!/^(?:parse|to)[A-Z]/.test(name)) return;
        for (const parameter of node.params) {
          const type = parameter.typeAnnotation?.typeAnnotation.typeName?.name;
          const record =
            ['RecordModel', 'RecordFields', 'NativeRecord'].includes(type) ||
            parameter.name === 'record';
          if (!record && parameter.name !== 'row') continue;
          if (!(record ? /^parse[A-Z]\w*Record$/ : /^parse[A-Z]\w*Row$/).test(name)) {
            context.report({
              node,
              message: 'Name row and record conversions parse<Thing>Row or parse<Thing>Record.',
            });
          }
        }
      },
      'TSInterfaceDeclaration, TSTypeLiteral'(node) {
        if (!/\/src\/(backend|storage)\//.test(context.filename)) return;
        const members = node.body?.body ?? node.members;
        if (
          members.length === 2 &&
          ['startsAtMs', 'endsAtMs'].every((name) =>
            members.some(
              (member) =>
                member.key?.name === name &&
                member.typeAnnotation?.typeAnnotation.type === 'TSNumberKeyword',
            ),
          )
        ) {
          context.report({ node, message: 'Import MaintenanceWindow from src/maintenance.ts.' });
        }
      },
      'Property, TSPropertySignature'(node) {
        if ((node.key.name ?? node.key.value) !== 'ok' || node.parent.type === 'ObjectPattern')
          return;
        const type = getTypeAtLocation(node.value ?? node.key);
        if (type.flags & ts.TypeFlags.BooleanLike) {
          context.report({
            node,
            message: 'Return a kind union instead of an { ok } result wrapper.',
          });
        }
      },
      TSUnionType(node) {
        const type = getTypeAtLocation(node);
        if (
          !type.isUnion() ||
          type.getProperty('kind') ||
          !type.types.every((part) => part.flags & ts.TypeFlags.Object)
        )
          return;
        const location = esTreeNodeToTSNodeMap.get(node);
        for (const property of type.getProperties()) {
          const name = property.getName();
          if (
            context.filename.endsWith('/src/rhythm/types.ts') &&
            (name === 'outcome' || (name === 'type' && node.parent.id?.name === 'Note'))
          )
            continue;
          const members = type.types.map((part) => part.getProperty(name));
          if (members.some((member) => !member)) continue;
          const fields = members.map((member) =>
            checker.getTypeOfSymbolAtLocation(member, location),
          );
          if (
            fields.every(
              (field) => field.isLiteral() || field.flags & ts.TypeFlags.BooleanLiteral,
            ) &&
            new Set(fields.map((field) => checker.typeToString(field))).size === fields.length
          ) {
            context.report({
              node,
              message: 'Name the union discriminant kind instead of ' + name + '.',
            });
            return;
          }
        }
      },
      'TSAsExpression, TSTypeAssertion'(node) {
        const value = getTypeAtLocation(node.expression);
        if (
          value.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown) &&
          !(getTypeAtLocation(node).flags & ts.TypeFlags.Unknown)
        ) {
          context.report({ node, message: 'Parse unknown input instead of asserting its type.' });
        }
      },
      'TSUnionType[types.length=2]'(node) {
        if (!context.filename.includes('/src/game/') || context.filename.includes('/view/')) return;
        const owner = node.parent.parent;
        const name = owner.key?.name ?? owner.name ?? owner.id?.name;
        if (!/(?:direction|delta|rows|step)$/i.test(name)) return;
        const values = node.types.map((type) => context.sourceCode.getText(type));
        if (values.includes('1') && values.includes('-1')) {
          context.report({ node, message: 'Use ListDirection for single-step list navigation.' });
        }
      },
    };
  },
};
