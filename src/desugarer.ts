import type * as AST from "./ast.js";

export class Desugarer {
    private tempVarCounter = 0;
    private constructors = new Set<string>(); // ADTのコンストラクタ名を記憶

    // 重複しない一時変数名を生成する
    private freshVarName(prefix: string): string {
        return `_${prefix}_${this.tempVarCounter++}`;
    }

    // エントリーポイント
    public desugarProgram(program: AST.Program): AST.Program {
        // フェーズ1: ADTのコンストラクタ名を収集
        for (const decl of program.declarations) {
            if (decl.kind === "AdtDecl") {
                for (const variant of decl.variants) {
                    this.constructors.add(variant.name);
                }
            }
        }

        // フェーズ2: AST全体の平坦化
        const desugaredDecls = program.declarations.map(decl => this.desugarDecl(decl));
        return { declarations: desugaredDecls };
    }

    private desugarDecl(decl: AST.Decl): AST.Decl {
        if (decl.kind === "FnDecl") {
            return { ...decl, body: this.desugarBlock(decl.body) };
        }
        return decl;
    }

    private desugarBlock(block: AST.Block): AST.Block {
        const statements: AST.Stmt[] = [];
        for (const stmt of block.statements) {
            statements.push(this.desugarStmt(stmt));
        }
        return { statements };
    }

    private desugarStmt(stmt: AST.Stmt): AST.Stmt {
        switch (stmt.kind) {
            case "Let":
                return { ...stmt, init: this.desugarExpr(stmt.init) };
            case "Var":
                return { ...stmt, init: this.desugarExpr(stmt.init) };
            case "Assign":
                return { ...stmt, target: this.desugarExpr(stmt.target), value: this.desugarExpr(stmt.value) };
            case "While":
                return { ...stmt, condition: this.desugarExpr(stmt.condition), body: this.desugarBlock(stmt.body) };
            case "ExprStmt":
                return { ...stmt, expr: this.desugarExpr(stmt.expr) };
            default:
                return stmt;
        }
    }

    private desugarExpr(expr: AST.Expr): AST.Expr {
        switch (expr.kind) {
            case "Identifier": {
                // コンストラクタ単体（引数なし）の利用を RecordLit に変換 (例: RClick -> { _tag: "RClick" })
                if (this.constructors.has(expr.name)) {
                    return {
                        kind: "RecordLit",
                        fields: [{ name: "_tag", value: { kind: "StringLit", value: expr.name } }]
                    };
                }
                return expr;
            }
            case "Call": {
                // コンストラクタ呼び出しを RecordLit に変換 (例: Ok(10) -> { _tag: "Ok", payload: 10 })
                if (expr.target.kind === "Identifier" && this.constructors.has(expr.target.name)) {
                    const tagName = expr.target.name;
                    const args = expr.args.map(a => this.desugarExpr(a));
                    
                    const fields: { name: string, value: AST.Expr }[] = [
                        { name: "_tag", value: { kind: "StringLit", value: tagName } }
                    ];

                    if (args.length === 1) {
                        fields.push({ name: "payload", value: args[0]! });
                    } else if (args.length > 1) {
                        // 複数引数はタプルとしてパッキング
                        fields.push({ name: "payload", value: { kind: "TupleLit", elements: args } });
                    }
                    return { kind: "RecordLit", fields };
                }
                return { ...expr, target: this.desugarExpr(expr.target), args: expr.args.map(a => this.desugarExpr(a)) };
            }
            case "Match":
                return this.desugarMatch(expr);
            case "BinaryOp":
                return { ...expr, left: this.desugarExpr(expr.left), right: this.desugarExpr(expr.right) };
            case "UnaryOp":
                return { ...expr, expr: this.desugarExpr(expr.expr) };
            case "If":
                return { 
                    ...expr, 
                    condition: this.desugarExpr(expr.condition), 
                    thenBlock: this.desugarBlock(expr.thenBlock), 
                    elseBlock: expr.elseBlock ? ('statements' in expr.elseBlock ? this.desugarBlock(expr.elseBlock) : this.desugarExpr(expr.elseBlock)) : null 
                };
            case "TupleLit":
            case "ArrayLit":
                return { ...expr, elements: expr.elements.map(e => this.desugarExpr(e)) };
            case "RecordLit":
                return { ...expr, fields: expr.fields.map(f => ({ name: f.name, value: this.desugarExpr(f.value) })) };
            case "ArrayAccess":
                return { ...expr, array: this.desugarExpr(expr.array), index: this.desugarExpr(expr.index) };
            case "RecordAccess":
                return { ...expr, record: this.desugarExpr(expr.record) };
            case "Use":
                return { ...expr, args: expr.args.map(a => this.desugarExpr(a)) };
            case "With":
                return { ...expr, handler: this.desugarExpr(expr.handler as any), body: this.desugarBlock(expr.body) };
            default:
                return expr;
        }
    }

    // --- パターンマッチの平坦化コアロジック ---

    private desugarMatch(matchExpr: AST.Expr & { kind: "Match" }): AST.Expr {
        const targetExpr = this.desugarExpr(matchExpr.target);
        const needsTemp = targetExpr.kind !== "Identifier";
        const targetVarName = needsTemp ? this.freshVarName("match_target") : (targetExpr as any).name;
        const targetVarExpr: AST.Expr = { kind: "Identifier", name: targetVarName };

        // 右から左へ（下から上へ）If-Elseチェーンを構築する
        let ifChain: AST.Expr | AST.Block | null = null;

        for (let i = matchExpr.cases.length - 1; i >= 0; i--) {
            const matchCase = matchExpr.cases[i]!;
            const res = this.compilePattern(targetVarExpr, matchCase.pattern);
            const conditions: AST.Expr[] = res.conditions;
            const bindings: AST.Stmt[] = res.bindings;
            if (matchCase.guard) {
                conditions.push(this.desugarExpr(matchCase.guard));
            }

            // 複数の条件を && で結合
            let finalCond: AST.Expr | null = null;
            if (conditions.length > 0) {
                finalCond = conditions[0]!;
                for (let j = 1; j < conditions.length; j++) {
                    finalCond = { kind: "BinaryOp", op: "&&", left: finalCond, right: conditions[j]! };
                }
            }

            // Thenブロックの構築 (変数の束縛 + 本体)
            const thenStatements: AST.Stmt[] = [...bindings];
            if ('statements' in matchCase.body) {
                thenStatements.push(...matchCase.body.statements.map(s => this.desugarStmt(s)));
            } else {
                thenStatements.push({ kind: "ExprStmt", expr: this.desugarExpr(matchCase.body) });
            }
            const thenBlock: AST.Block = { statements: thenStatements };

            if (!finalCond) {
                // ワイルドカード (catch-all) の場合
                ifChain = thenBlock;
            } else {
                ifChain = {
                    kind: "If",
                    condition: finalCond,
                    thenBlock: thenBlock,
                    elseBlock: ifChain
                };
            }
        }

        if (!ifChain) throw new Error("Desugar Error: Empty match expression");

        // 一時変数（ターゲット）を評価するためのクロージャ（即時実行関数）でラップする
        if (needsTemp) {
            const closureBlock: AST.Block = {
                statements: [
                    { kind: "Let", name: { kind: "PatId", name: targetVarName }, typeAnnot: null, init: targetExpr }
                ]
            };
            if ('statements' in ifChain) closureBlock.statements.push(...ifChain.statements);
            else closureBlock.statements.push({ kind: "ExprStmt", expr: ifChain });

            return { kind: "Call", target: { kind: "Closure", params: [], body: closureBlock }, args: [] };
        } else {
            if ('statements' in ifChain) {
                return { kind: "Call", target: { kind: "Closure", params: [], body: ifChain as AST.Block }, args: [] };
            }
            return ifChain as AST.Expr;
        }
    }

// 単一のパターンを「条件式」と「変数束縛」のリストに変換
    private compilePattern(target: AST.Expr, pattern: AST.Pattern): { conditions: AST.Expr[], bindings: AST.Stmt[] } {
        switch (pattern.kind) {
            case "PatWildcard":
                return { conditions: [], bindings: [] };
            case "PatId":
                return {
                    conditions: [],
                    bindings: [{ kind: "Let", name: pattern, typeAnnot: null, init: target }]
                };
            case "PatLit": {
                // リテラルの型を AST.Expr として明示的に構築する
                let rightExpr: AST.Expr;
                if (typeof pattern.value === "boolean") {
                    rightExpr = { kind: "BoolLit", value: pattern.value };
                } else if (typeof pattern.value === "number") {
                    rightExpr = { kind: "IntLit", value: pattern.value };
                } else {
                    rightExpr = { kind: "StringLit", value: pattern.value };
                }
                
                return {
                    // conditions 配列に AST.Expr 型を指定
                    conditions: [{ kind: "BinaryOp", op: "==", left: target, right: rightExpr } as AST.Expr],
                    bindings: []
                };
            }
            case "PatTuple": {
                const conds: AST.Expr[] = [];
                const binds: AST.Stmt[] = [];
                pattern.elements.forEach((elem, idx) => {
                    const elemTarget: AST.Expr = { kind: "RecordAccess", record: target, field: idx.toString() };
                    const res = this.compilePattern(elemTarget, elem);
                    conds.push(...res.conditions);
                    binds.push(...res.bindings);
                });
                return { conditions: conds, bindings: binds };
            }
            case "PatConstructor": {
                const tagCheck: AST.Expr = {
                    kind: "BinaryOp",
                    op: "==",
                    left: { kind: "RecordAccess", record: target, field: "_tag" },
                    right: { kind: "StringLit", value: pattern.name }
                };
                const c: AST.Expr[] = [tagCheck]; 
                const b: AST.Stmt[] = [];

                if (pattern.payload) {
                    const payloadTarget: AST.Expr = { kind: "RecordAccess", record: target, field: "payload" };
                    const res = this.compilePattern(payloadTarget, pattern.payload);
                    c.push(...res.conditions);
                    b.push(...res.bindings);
                }
                return { conditions: c, bindings: b };
            }
        }
    }
}