import type * as AST from "./ast.js";

// --- 型チェッカー内部で扱う型の表現 ---
// AST.TypeNode をそのまま利用します
export type Type = AST.TypeNode;

// --- 変数の情報 ---
export interface VarInfo {
    type: Type;
    isMutable: boolean; // var で宣言されたか
}

// --- ブロックスコープの型環境 ---
export class TypeEnv {
    private vars = new Map<string, VarInfo>();
    constructor(private parent: TypeEnv | null = null) {}

    public defineVar(name: string, type: Type, isMutable: boolean, node?: any): void {
        if (this.vars.has(name)) {
            TypeChecker.error(node, `Variable '${name}' is already defined in this scope.`);
        }
        this.vars.set(name, { type, isMutable });
    }

    public lookupVar(name: string): VarInfo | null {
        return this.vars.get(name) || (this.parent ? this.parent.lookupVar(name) : null);
    }

    public enterScope(): TypeEnv {
        return new TypeEnv(this);
    }
}

// --- 型チェッカー本体 ---
export class TypeChecker {
    private functions = new Map<string, { params: { name: string, type: Type }[], retType: Type, effects: string[] }>();
    private adts = new Map<string, AST.AdtDecl>();
    private effects = new Map<string, AST.EffectDecl>();
    private effectAliases = new Map<string, string[]>();
    private handlers = new Map<string, string>(); // handler名 -> 処理するエフェクト名

    // エラー報告ユーティリティ
    public static error(node: any, msg: string): never {
        const line = node && (node as any).line !== undefined ? (node as any).line : "?";
        const col = node && (node as any).col !== undefined ? (node as any).col : "?";
        throw new Error(`[TypeError] at line ${line}, col ${col}:\n  ${msg}`);
    }

    private isTypeEqual(t1: Type, t2: Type): boolean {
        if (t1.kind !== t2.kind) return false;
        switch (t1.kind) {
            case "IntType": case "StringType": case "BoolType": case "UnitType":
                return true;
            case "CustomType":
                return t1.name === (t2 as typeof t1).name;
            case "ArrayType":
                return this.isTypeEqual(t1.elementType, (t2 as typeof t1).elementType);
            case "TupleType":
                const tuple2 = t2 as typeof t1;
                if (t1.elementTypes.length !== tuple2.elementTypes.length) return false;
                return t1.elementTypes.every((t, i) => this.isTypeEqual(t, tuple2.elementTypes[i]!));
            case "MapType":
                const map2 = t2 as typeof t1;
                return this.isTypeEqual(t1.keyType, map2.keyType) && this.isTypeEqual(t1.valueType, map2.valueType);
            case "RecordType":
                const rec2 = t2 as typeof t1;
                if (t1.fields.length !== rec2.fields.length) return false;
                return t1.fields.every((f, i) => f.name === rec2.fields[i]!.name && this.isTypeEqual(f.type, rec2.fields[i]!.type));
            default:
                return false;
        }
    }

    // エフェクトのエイリアスを展開する
    private expandEffects(effs: string[]): Set<string> {
        const expanded = new Set<string>();
        for (const e of effs) {
            if (this.effectAliases.has(e)) {
                this.effectAliases.get(e)!.forEach(aliasEff => expanded.add(aliasEff));
            } else {
                expanded.add(e);
            }
        }
        return expanded;
    }

    public checkProgram(program: AST.Program): void {
        this.collectTopLevel(program);
        const globalEnv = new TypeEnv();
        for (const decl of program.declarations) {
            if (decl.kind === "FnDecl") {
                this.checkFnDecl(decl, globalEnv);
            }
        }
    }

    private collectTopLevel(program: AST.Program): void {
        for (const decl of program.declarations) {
            switch (decl.kind) {
                case "FfiDecl":
                    this.functions.set(decl.name, { params: decl.params, retType: decl.retType, effects: ["AHK"] }); // FFIは暗黙のAHKエフェクト
                    break;
                case "FnDecl":
                    if (this.functions.has(decl.name)) TypeChecker.error(decl, `Function '${decl.name}' is already defined.`);
                    this.functions.set(decl.name, { params: decl.params, retType: decl.retType, effects: decl.effects });
                    break;
                case "AdtDecl":
                    if (this.adts.has(decl.name)) TypeChecker.error(decl, `ADT '${decl.name}' is already defined.`);
                    this.adts.set(decl.name, decl);
                    
                    for (const variant of decl.variants) {
                        let params: {name: string, type: Type}[] = [];
                        if (variant.payloadType) {
                            if (variant.payloadType.kind === "TupleType") {
                                params = variant.payloadType.elementTypes.map((t, i) => ({ name: `p${i}`, type: t }));
                            } else {
                                params = [{ name: "payload", type: variant.payloadType }];
                            }
                        }
                        this.functions.set(variant.name, { params, retType: { kind: "CustomType", name: decl.name }, effects: [] });
                    }
                    break;
                case "EffectDecl":
                    if (this.effects.has(decl.name)) TypeChecker.error(decl, `Effect '${decl.name}' is already defined.`);
                    this.effects.set(decl.name, decl);
                    break;
                case "TypeAlias":
                    this.effectAliases.set(decl.name, decl.effects);
                    break;
                case "HandlerDecl":
                    this.handlers.set(decl.name, decl.handler.effectName);
                    break;
            }
        }
    }

    private checkFnDecl(decl: AST.FnDecl, env: TypeEnv): void {
        const fnEnv = env.enterScope();
        for (const param of decl.params) {
            fnEnv.defineVar(param.name, param.type, false, decl);
        }

        const accumulatedEffects = new Set<string>();
        const actualRetType = this.checkBlock(decl.body, fnEnv, accumulatedEffects);

        if (!this.isTypeEqual(decl.retType, actualRetType)) {
            TypeChecker.error(decl, `Return type mismatch in function '${decl.name}'.\n  Expected: ${this.formatType(decl.retType)}\n  Actual:   ${this.formatType(actualRetType)}`);
        }

        // 発生したエフェクトが宣言に含まれているか検証
        const allowedEffects = this.expandEffects(decl.effects);
        for (const eff of accumulatedEffects) {
            if (!allowedEffects.has(eff)) {
                TypeChecker.error(decl, `Function '${decl.name}' triggers unhandled effect '${eff}'.\n  You must add '<${eff}>' to the function signature or handle it with 'with handler'.`);
            }
        }
    }

    private checkBlock(block: AST.Block, env: TypeEnv, effects: Set<string>): Type {
        const blockEnv = env.enterScope();
        let lastType: Type = { kind: "UnitType" };
        for (const stmt of block.statements) {
            lastType = this.checkStmt(stmt, blockEnv, effects);
        }
        return lastType;
    }

    private checkStmt(stmt: AST.Stmt, env: TypeEnv, effects: Set<string>): Type {
        switch (stmt.kind) {
            case "Let": {
                const initType = this.checkExpr(stmt.init, env, effects);
                const expectedType = stmt.typeAnnot || initType;
                if (stmt.typeAnnot && !this.isTypeEqual(stmt.typeAnnot, initType)) {
                    TypeChecker.error(stmt, `Type mismatch in let statement.\n  Expected: ${this.formatType(stmt.typeAnnot)}\n  Actual:   ${this.formatType(initType)}`);
                }
                this.checkPattern(stmt.name, expectedType, env, false);
                return { kind: "UnitType" };
            }
            case "Var": {
                const initType = this.checkExpr(stmt.init, env, effects);
                if (stmt.typeAnnot && !this.isTypeEqual(stmt.typeAnnot, initType)) {
                    TypeChecker.error(stmt, `Type mismatch in var statement.\n  Expected: ${this.formatType(stmt.typeAnnot)}\n  Actual:   ${this.formatType(initType)}`);
                }
                // Var は AST 上ですでに name: string として定義されているため直接使用
                env.defineVar(stmt.name, stmt.typeAnnot || initType, true, stmt);
                return { kind: "UnitType" };
            }
            case "Assign": {
                const targetType = this.checkExpr(stmt.target, env, effects);
                const valueType = this.checkExpr(stmt.value, env, effects);

                if (!this.isTypeEqual(targetType, valueType)) {
                    TypeChecker.error(stmt, `Type mismatch in assignment.\n  Target type: ${this.formatType(targetType)}\n  Value type:  ${this.formatType(valueType)}`);
                }

                if (stmt.target.kind === "Identifier") {
                    const info = env.lookupVar(stmt.target.name);
                    if (info && !info.isMutable) {
                        TypeChecker.error(stmt, `Cannot reassign to immutable variable '${stmt.target.name}'. Use 'var' instead of 'let' for mutable variables.`);
                    }
                }
                
                // 再代入や配列・レコードの破壊的変更は <Mut> エフェクトを発生させる
                effects.add("Mut");
                return { kind: "UnitType" };
            }
            case "While": {
                const loopEffects = new Set<string>();
                const condType = this.checkExpr(stmt.condition, env, loopEffects);
                if (condType.kind !== "BoolType") TypeChecker.error(stmt, `While condition must be bool, got ${this.formatType(condType)}.`);
                
                this.checkBlock(stmt.body, env, loopEffects);
                
                // ループが純粋でないことを検証 (無限ループ防止)
                if (loopEffects.size === 0) {
                    TypeChecker.error(stmt, `Pure while loop detected. Loop condition or body must trigger at least one effect (e.g., assignment or 'use') to prevent infinite loops.`);
                }
                
                // 発生したエフェクトを外側に伝播させる
                loopEffects.forEach(e => effects.add(e));
                return { kind: "UnitType" };
            }
            case "ExprStmt": {
                return this.checkExpr(stmt.expr, env, effects);
            }
            case "Return": {
                TypeChecker.error(stmt, `Explicit 'return' statements are not supported. Use implicit return (last expression in block) or early return effects.`);
            }
            default:
                TypeChecker.error(stmt, `Unimplemented statement checking.`);
        }
    }

    private checkExpr(expr: AST.Expr, env: TypeEnv, effects: Set<string>): Type {
        switch (expr.kind) {
            case "IntLit": return { kind: "IntType" };
            case "StringLit": return { kind: "StringType" };
            case "BoolLit": return { kind: "BoolType" };
            case "Identifier": {
                const info = env.lookupVar(expr.name);
                if (info) return info.type;
                const fnInfo = this.functions.get(expr.name);
                if (fnInfo) return { kind: "FunctionType", params: fnInfo.params.map(p => p.type), retType: fnInfo.retType, effects: fnInfo.effects };
                
                // ▼ return を追加してTSのフォールスルー警告を回避 ▼
                return TypeChecker.error(expr, `Undefined identifier '${expr.name}'.`);
            }
            case "BinaryOp": {
                const leftType = this.checkExpr(expr.left, env, effects);
                const rightType = this.checkExpr(expr.right, env, effects);
                if (["+", "-", "*", "/"].includes(expr.op)) {
                    if (leftType.kind !== "IntType" || rightType.kind !== "IntType") {
                        return TypeChecker.error(expr, `Operator '${expr.op}' requires int, got ${this.formatType(leftType)} and ${this.formatType(rightType)}.`);
                    }
                    return { kind: "IntType" };
                }
                if (["==", "!=", "<", ">", "<=", ">="].includes(expr.op)) {
                    if (!this.isTypeEqual(leftType, rightType)) return TypeChecker.error(expr, `Operator '${expr.op}' requires matching types, got ${this.formatType(leftType)} and ${this.formatType(rightType)}.`);
                    return { kind: "BoolType" };
                }
                
                // ▼ return を追加 ▼
                return TypeChecker.error(expr, `Unknown binary operator '${expr.op}'.`);
            }
            case "Call": {
                const targetType = this.checkExpr(expr.target, env, effects);
                // "FnType" -> "FunctionType", "paramTypes" -> "params" に変更
                if (targetType.kind !== "FunctionType") TypeChecker.error(expr, `Cannot call a non-function.`);
                if (targetType.params.length !== expr.args.length) TypeChecker.error(expr, `Argument count mismatch. Expected ${targetType.params.length}, got ${expr.args.length}.`);
                
                expr.args.forEach((arg, i) => {
                    const argType = this.checkExpr(arg, env, effects);
                    if (!this.isTypeEqual(argType, targetType.params[i]!)) {
                        TypeChecker.error(arg, `Argument type mismatch.\n  Expected: ${this.formatType(targetType.params[i]!)}\n  Actual:   ${this.formatType(argType)}`);
                    }
                });
                
                // 呼び出した関数のエフェクトを現在の文脈に伝播させる
                this.expandEffects(targetType.effects).forEach(e => effects.add(e));
                return targetType.retType;
            }
            case "TupleLit":
                return { kind: "TupleType", elementTypes: expr.elements.map(e => this.checkExpr(e, env, effects)) };
            case "ArrayLit": {
                if (expr.elements.length === 0) TypeChecker.error(expr, `Cannot infer type of empty array. Please provide type annotation.`);
                const elementType = this.checkExpr(expr.elements[0]!, env, effects);
                for (let i = 1; i < expr.elements.length; i++) {
                    const t = this.checkExpr(expr.elements[i]!, env, effects);
                    if (!this.isTypeEqual(elementType, t)) TypeChecker.error(expr, `Array elements must have the same type.\n  Expected: ${this.formatType(elementType)}\n  Actual:   ${this.formatType(t)}`);
                }
                return { kind: "ArrayType", elementType };
            }
            case "RecordLit":
                return { kind: "RecordType", fields: expr.fields.map(f => ({ name: f.name, type: this.checkExpr(f.value, env, effects) })) };
            case "ArrayAccess": {
                const arrayType = this.checkExpr(expr.array, env, effects);
                const indexType = this.checkExpr(expr.index, env, effects);
                if (arrayType.kind !== "ArrayType") TypeChecker.error(expr, `Target of array access must be an array, got ${this.formatType(arrayType)}.`);
                if (indexType.kind !== "IntType") TypeChecker.error(expr, `Array index must be an int, got ${this.formatType(indexType)}.`);
                return arrayType.elementType;
            }
            case "RecordAccess": {
                const targetType = this.checkExpr(expr.record, env, effects);
                if (targetType.kind === "TupleType") {
                    const idx = parseInt(expr.field, 10);
                    if (isNaN(idx) || idx < 0 || idx >= targetType.elementTypes.length) TypeChecker.error(expr, `Invalid tuple index '${expr.field}'.`);
                    return targetType.elementTypes[idx]!;
                } else if (targetType.kind === "RecordType") {
                    const field = targetType.fields.find(f => f.name === expr.field);
                    if (!field) TypeChecker.error(expr, `Record has no field named '${expr.field}'.`);
                    return field.type;
                }
                TypeChecker.error(expr, `Target does not support field access, got ${this.formatType(targetType)}.`);
            }
            case "UnaryOp": {
                const t = this.checkExpr(expr.expr, env, effects);
                if (expr.op === "-") {
                    if (t.kind !== "IntType") TypeChecker.error(expr, `Operator '-' requires int.`);
                    return { kind: "IntType" };
                } else if (expr.op === "!") {
                    if (t.kind !== "BoolType") TypeChecker.error(expr, `Operator '!' requires bool.`);
                    return { kind: "BoolType" };
                }
                TypeChecker.error(expr, `Unknown unary operator '${expr.op}'.`);
            }
            case "If": {
                const condType = this.checkExpr(expr.condition, env, effects);
                if (condType.kind !== "BoolType") TypeChecker.error(expr, `If condition must be bool.`);
                const thenType = this.checkBlock(expr.thenBlock, env, effects);
                if (expr.elseBlock) {
                    const elseType = 'statements' in expr.elseBlock ? this.checkBlock(expr.elseBlock, env, effects) : this.checkExpr(expr.elseBlock, env, effects);
                    if (!this.isTypeEqual(thenType, elseType)) {
                        TypeChecker.error(expr, `If branches have mismatched types.\n  Then: ${this.formatType(thenType)}\n  Else: ${this.formatType(elseType)}`);
                    }
                    return thenType;
                } else {
                    if (thenType.kind !== "UnitType") TypeChecker.error(expr, `If expression without else block must return unit.`);
                    return { kind: "UnitType" };
                }
            }
            case "Closure": {
                const closureEnv = env.enterScope();
                const params: Type[] = []; // 変数名を params に変更
                for (const p of expr.params) {
                    if (!p.type) TypeChecker.error(expr, `Closure parameters require explicit type annotations.`);
                    closureEnv.defineVar(p.name, p.type, false, expr);
                    params.push(p.type);
                }
                const innerEffects = new Set<string>();
                const retType = 'statements' in expr.body ? this.checkBlock(expr.body, closureEnv, innerEffects) : this.checkExpr(expr.body, closureEnv, innerEffects);
                // "FnType" -> "FunctionType" に変更
                return { kind: "FunctionType", params, retType, effects: Array.from(innerEffects) };
            }
            case "Use": {
                const effect = this.effects.get(expr.effect);
                if (!effect) TypeChecker.error(expr, `Unknown effect '${expr.effect}'.`);
                const op = effect.operations.find(o => o.name === expr.op);
                if (!op) TypeChecker.error(expr, `Effect '${expr.effect}' has no operation '${expr.op}'.`);
                if (op.params.length !== expr.args.length) TypeChecker.error(expr, `Argument count mismatch for operation '${expr.effect}.${expr.op}'. Expected ${op.params.length}, got ${expr.args.length}.`);
                
                expr.args.forEach((arg, i) => {
                    const argType = this.checkExpr(arg, env, effects);
                    if (!this.isTypeEqual(argType, op.params[i]!.type)) {
                        TypeChecker.error(arg, `Argument type mismatch for '${op.params[i]!.name}'.\n  Expected: ${this.formatType(op.params[i]!.type)}\n  Actual:   ${this.formatType(argType)}`);
                    }
                });
                
                // エフェクトを発生させる
                effects.add(expr.effect);
                return op.retType;
            }
            case "With": {
                const innerEffects = new Set<string>();
                let handledEffectName = "";
                
                if ('effectName' in expr.handler) {
                    handledEffectName = expr.handler.effectName;
                    // インラインハンドラの型チェック処理（今回は簡略化）
                } else {
                    if (expr.handler.kind !== "Identifier" || !this.handlers.has(expr.handler.name)) {
                        TypeChecker.error(expr, `Invalid or undefined handler provided to 'with' expression.`);
                    }
                    handledEffectName = this.handlers.get(expr.handler.name)!;
                }

                const retType = this.checkBlock(expr.body, env, innerEffects);
                
                // ハンドラによって処理されたエフェクトを消費（削除）する
                innerEffects.delete(handledEffectName);
                
                // 残りのエフェクトを外側に伝播させる
                innerEffects.forEach(e => effects.add(e));
                return retType;
            }
            case "Match":
                return this.checkMatchExpr(expr, env, effects);
            default:
                TypeChecker.error(expr, `Unimplemented expression checking.`);
        }
    }

    private checkMatchExpr(expr: AST.Expr & { kind: "Match" }, env: TypeEnv, effects: Set<string>): Type {
        const targetType = this.checkExpr(expr.target, env, effects);
        let returnType: Type | null = null;
        
        const handledConstructors = new Set<string>();
        let hasCatchAll = false;

        for (const matchCase of expr.cases) {
            const caseEnv = env.enterScope();
            this.checkPattern(matchCase.pattern, targetType, caseEnv, false);

            if (matchCase.pattern.kind === "PatConstructor") {
                handledConstructors.add(matchCase.pattern.name);
            } else if (matchCase.pattern.kind === "PatWildcard" || matchCase.pattern.kind === "PatId") {
                hasCatchAll = true;
            }

            if (matchCase.guard) {
                const guardType = this.checkExpr(matchCase.guard, caseEnv, effects);
                if (guardType.kind !== "BoolType") TypeChecker.error(matchCase.guard, `Match guard condition must be bool.`);
            }

            const bodyType = 'statements' in matchCase.body 
                ? this.checkBlock(matchCase.body, caseEnv, effects) 
                : this.checkExpr(matchCase.body, caseEnv, effects);

            if (!returnType) {
                returnType = bodyType;
            } else if (!this.isTypeEqual(returnType, bodyType)) {
                TypeChecker.error(matchCase.body, `Match cases have mismatched types.\n  Expected: ${this.formatType(returnType)}\n  Actual:   ${this.formatType(bodyType)}`);
            }
        }

        if (!returnType) TypeChecker.error(expr, `Match expression must have at least one case.`);

        // 網羅性チェック (Exhaustiveness checking)
        if (targetType.kind === "CustomType" && !hasCatchAll) {
            const adt = this.adts.get(targetType.name);
            if (adt) {
                for (const variant of adt.variants) {
                    if (!handledConstructors.has(variant.name)) {
                        TypeChecker.error(expr, `Pattern matching is not exhaustive.\n  Missing case for constructor '${variant.name}' in ADT '${adt.name}'.`);
                    }
                }
            }
        }

        return returnType;
    }

    private checkPattern(pattern: AST.Pattern, expectedType: Type, env: TypeEnv, isMutable: boolean): void {
        switch (pattern.kind) {
            case "PatWildcard":
                break;
            case "PatId":
                env.defineVar(pattern.name, expectedType, isMutable, pattern);
                break;
            case "PatTuple":
                if (expectedType.kind !== "TupleType" || expectedType.elementTypes.length !== pattern.elements.length) {
                    TypeChecker.error(pattern, `Pattern mismatch: expected tuple of length ${expectedType.kind === "TupleType" ? expectedType.elementTypes.length : "?"}.`);
                }
                pattern.elements.forEach((p, i) => this.checkPattern(p, expectedType.elementTypes[i]!, env, isMutable));
                break;
            case "PatConstructor":
                if (expectedType.kind !== "CustomType") {
                    TypeChecker.error(pattern, `Cannot match constructor '${pattern.name}' against type ${this.formatType(expectedType)}.`);
                }
                const adt = this.adts.get(expectedType.name);
                if (!adt) TypeChecker.error(pattern, `Unknown ADT '${expectedType.name}'.`);
                
                const variant = adt.variants.find(v => v.name === pattern.name);
                if (!variant) TypeChecker.error(pattern, `Constructor '${pattern.name}' does not belong to ADT '${adt.name}'.`);
                
                if (variant.payloadType) {
                    if (!pattern.payload) TypeChecker.error(pattern, `Constructor '${pattern.name}' requires a payload of type ${this.formatType(variant.payloadType)}.`);
                    this.checkPattern(pattern.payload, variant.payloadType, env, isMutable);
                } else if (pattern.payload) {
                    TypeChecker.error(pattern, `Constructor '${pattern.name}' does not take a payload.`);
                }
                break;
            case "PatLit":
                if (typeof pattern.value === "number" && expectedType.kind !== "IntType") TypeChecker.error(pattern, `Literal pattern type mismatch.`);
                if (typeof pattern.value === "string" && expectedType.kind !== "StringType") TypeChecker.error(pattern, `Literal pattern type mismatch.`);
                if (typeof pattern.value === "boolean" && expectedType.kind !== "BoolType") TypeChecker.error(pattern, `Literal pattern type mismatch.`);
                break;
        }
    }

    private formatType(type: Type): string {
        if (type.kind === "FunctionType") return `(${type.params.map(t => this.formatType(t)).join(", ")}) -> ${this.formatType(type.retType)}`;
        if (type.kind === "CustomType") return type.name;
        if (type.kind === "TupleType") return `tuple(${type.elementTypes.map(t => this.formatType(t)).join(", ")})`;
        if (type.kind === "ArrayType") return `array(${this.formatType(type.elementType)})`;
        return type.kind.replace("Type", "").toLowerCase();
    }
}