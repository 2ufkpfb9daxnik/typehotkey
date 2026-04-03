// 型注釈やエイリアス
type TypeNode =
    | { kind: "IntType" }
    | { kind: "StringType" }
    | { kind: "UnitType" }
    | { kind: "BoolType" }
    | { kind: "ArrayType", elementType: TypeNode }
    | { kind: "RecordType", fields: { name: string, type: TypeNode }[] }
    | { kind: "MapType", keyType: TypeNode, valueType: TypeNode }
    | { kind: "TupleType", elementTypes: TypeNode[] }
    | { kind: "CustomType", name: string } // ADTやエイリアス
    | { kind: "FunctionType", params: TypeNode[], effects: string[], retType: TypeNode };

// パターンマッチのパターン
type Pattern =
    | { kind: "PatWildcard" } // _
    | { kind: "PatId", name: string } // 変数束縛
    | { kind: "PatLit", value: number | string | boolean } // リテラル
    | { kind: "PatTuple", elements: Pattern[] } // (x, y)
    | { kind: "PatConstructor", name: string, payload: Pattern | null }; // Ok(x), None

// 式
type Expr =
    | { kind: "IntLit", value: number }
    | { kind: "StringLit", value: string }
    | { kind: "BoolLit", value: boolean }
    | { kind: "Identifier", name: string }
    // データ構造
    | { kind: "TupleLit", elements: Expr[] }
    | { kind: "ArrayLit", elements: Expr[] }
    | { kind: "RecordLit", fields: { name: string, value: Expr }[] }
    | { kind: "ArrayAccess", array: Expr, index: Expr }
    | { kind: "RecordAccess", record: Expr, field: string }
    // 制御・関数
    | { kind: "Call", target: Expr, args: Expr[] }
    | { kind: "Closure", params: { name: string, type: TypeNode | null }[], body: Expr | Block }
    | { kind: "Match", target: Expr, cases: MatchCase[] }
    | { kind: "BinaryOp", op: string, left: Expr, right: Expr }
    | { kind: "UnaryOp", op: string, expr: Expr }
    | { kind: "If", condition: Expr, thenBlock: Block, elseBlock: Block | Expr | null }
    // エフェクト関連
    | { kind: "Use", effect: string, op: string, args: Expr[] }
    | { kind: "With", handler: Expr | InlineHandler, body: Block };

type MatchCase = { pattern: Pattern, guard: Expr | null, body: Expr | Block };

type InlineHandler = { 
    effectName: string, 
    cases: { op: string, params: string[], k: string, body: Block }[] 
};

// 文とブロック
type Stmt =
    | { kind: "Let", name: Pattern, typeAnnot: TypeNode | null, init: Expr }
    | { kind: "Var", name: string, typeAnnot: TypeNode | null, init: Expr }
    | { kind: "Assign", target: Expr, value: Expr } // 脱糖フェーズでエフェクトに変換される
    | { kind: "While", condition: Expr, body: Block }
    | { kind: "Return", value: Expr }
    | { kind: "ExprStmt", expr: Expr }; // 式を文として評価（副作用目的）

type Block = { statements: Stmt[] };

// トップレベル宣言の各要素を独立した型として定義
export type ImportDecl = { kind: "ImportDecl", elements: string[], modulePath: string };
export type FfiDecl = { kind: "FfiDecl", isExport: boolean, name: string, params: { name: string, type: TypeNode }[], retType: TypeNode, ahkName: string };
export type TypeAlias = { kind: "TypeAlias", isExport: boolean, name: string, effects: string[] };
export type AdtDecl = { kind: "AdtDecl", isExport: boolean, name: string, variants: { name: string, payloadType: TypeNode | null }[] };
export type EffectDecl = { kind: "EffectDecl", isExport: boolean, name: string, operations: { name: string, params: { name: string, type: TypeNode }[], retType: TypeNode }[] };
export type HandlerDecl = { kind: "HandlerDecl", isExport: boolean, name: string, handler: InlineHandler };
export type FnDecl = { kind: "FnDecl", isExport: boolean, name: string, params: { name: string, type: TypeNode }[], effects: string[], retType: TypeNode, body: Block };

// Decl ユニオン型で束ねる
type Decl = ImportDecl | FfiDecl | TypeAlias | AdtDecl | EffectDecl | HandlerDecl | FnDecl;

type Program = { declarations: Decl[] };

// export に追加
export type { TypeNode, Pattern, Expr, Stmt, Block, Decl, Program, MatchCase, InlineHandler };