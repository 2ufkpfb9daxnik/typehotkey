import type { Token, TokenType } from "./lexer.js";
import type * as AST from "./ast.js";

export class Parser {
    private pos: number = 0;

    constructor(private tokens: Token[]) {}

    // 現在のトークンを見る
    private peek(offset: number = 0): Token {
        if (this.pos + offset >= this.tokens.length) {
            return this.tokens[this.tokens.length - 1]!; // EOF
        }
        return this.tokens[this.pos + offset]!;
    }

    // トークンを1つ進める
    private advance(): Token {
        const token = this.peek();
        this.pos++;
        return token;
    }

    // 指定した種類のトークンかチェックし、そうであれば進める(違えばエラー)
    private consume(type: TokenType, errorMessage: string): Token {
        const token = this.peek();
        if (token.type === type) {
            return this.advance();
        }
        throw new Error(`[Parser Error] ${errorMessage} at line ${token.line}, col ${token.col}. Found ${token.value}`);
    }

    // 特定の値を持つトークンかチェック(キーワードや記号の確認に使う)
    private consumeValue(type: TokenType, value: string, errorMessage: string): Token {
        const token = this.peek();
        if (token.type === type && token.value === value) {
            return this.advance();
        }
        throw new Error(`[Parser Error] ${errorMessage} at line ${token.line}, col ${token.col}. Found ${token.value}`);
    }

    // --- ここからASTの組み立て ---

    // エントリーポイント(プログラム全体をパースする)
    public parseProgram(): AST.Program {
        const declarations: AST.Decl[] = [];

        while (this.peek().type !== "EOF") {
            declarations.push(this.parseDecl());
        }

        return { declarations };
    }

    // トップレベル宣言のパース
    private parseDecl(): AST.Decl {
        // 1. インポート宣言 (import { ... } from "...")
        if (this.peek().type === "Keyword" && this.peek().value === "import") {
            return this.parseImportDecl();
        }
        
        // 2. export修飾子の確認
        let isExport = false;
        if (this.peek().type === "Keyword" && this.peek().value === "export") {
            this.advance();
            isExport = true;
        }

        const token = this.peek();

        if (token.type === "Keyword") {
            switch (token.value) {
                case "fn": return this.parseFnDecl(isExport);
                case "ffi": return this.parseFfiDecl(isExport);
                case "type": return this.parseTypeDecl(isExport);
                case "eff": return this.parseEffDecl(isExport);
                case "let":
                    // ハンドラの分離定義 (let MyHandler = handler ...) と区別するため、'let' の後に 'handler' が続くかで判定する
                    const nextToken = this.peek(1);
                    if ((nextToken.type === "UpperId" || nextToken.type === "LowerId") && this.peek(2).value === "=" && this.peek(3).value === "handler") {
                        return this.parseHandlerDecl(isExport);
                    }
                    break;
            }
        }

        throw new Error(`[Parser Error] Unexpected top-level declaration at line ${token.line}, col ${token.col}. Found ${token.value}`);
    }

    // --- インポート宣言 ---
    private parseImportDecl(): AST.Decl{
        this.advance(); // 'import' を消費
        this.consumeValue("Punctuation", "{", "Expected '{' for import elements");

        const elements: string[] = [];
        if (!(this.peek().type === "Punctuation" && this.peek().value === "}")) {
            do {
                if (this.peek().type === "Punctuation" && this.peek().value === "}" ) break;
                
                const token = this.peek();
                if (token.type === "UpperId" || token.type === "LowerId") {
                    elements.push(token.value);
                    this.advance(); // トークンを消費
                } else {
                    throw new Error(`[Parser Error] Expected imported name at line ${token.line}, col ${token.col}. Found ${token.value}`);
                }
                
            } while (this.peek().type === "Punctuation" && this.peek().value === "," && this.advance());
        }
        this.consumeValue("Punctuation", "}", "Expected '}' to close import elements");

        this.consumeValue("LowerId", "from", "Expected 'from' after import elements");
        const modulePathToken = this.consume("String", "Expected module path string");

        return { kind: "ImportDecl", elements, modulePath: modulePathToken.value };
    }

    // --- FFI宣言 ---
    private parseFfiDecl(isExport: boolean): AST.Decl {
        this.advance(); // 'ffi' を消費
        this.consumeValue("Keyword", "fn", "Expected 'fn' after ffi");
        const nameToken = this.consume("LowerId", "Expected ffi function name");

        this.consumeValue("Punctuation", "(", "Expected '(' ");
        const params: { name: string, type: AST.TypeNode }[] = [];
        if (!(this.peek().type === "Punctuation" && this.peek().value === ")")) {
            do {
                if (this.peek().type === "Punctuation" && this.peek().value === ")") break;
                params.push(this.parseParam());
            } while (this.peek().type === "Punctuation" && this.peek().value === "," && this.advance());
        }
        this.consumeValue("Punctuation", ")", "Expected ')'");

        this.consumeValue("Operator", "->", "Expected '->'");
        const retType = this.parseType();

        return { kind: "FfiDecl", isExport, name: nameToken.value, params, retType, ahkName: nameToken.value };
    }

    // --- 型定義、ADT定義、エフェクトのエイリアス ---
    private parseTypeDecl(isExport: boolean): AST.Decl {
        this.advance(); // 'type' を消費
        const nameToken = this.consume("UpperId", "Expected Type name");
        this.consumeValue("Operator", "=", "Expected '=' in type declaration");

        // 1. エフェクトのエイリアス (type IO = <Window, Console>)
        if (this.peek().type === "Operator" && this.peek().value === "<") {
            this.advance(); // '<' を消費
            const effects: string[] = [];
            if (!(this.peek().type === "Operator" && this.peek().value === ">")) {
                do {
                    effects.push(this.consume("UpperId", "Expected effect name").value);
                } while (this.peek().type === "Punctuation" && this.peek().value === "," && this.advance());
            }
            this.consumeValue("Operator", ">", "Expected '>' to close effect alias");
            return { kind: "TypeAlias", isExport, name: nameToken.value, effects };
        }

        // 2. ADT (type Option = Some(int) | None)
        const variants: { name: string, payloadType: AST.TypeNode | null } [] = [];
        do {
            // パイプ | は先頭にあっても無視する (複数行書き対応)
            if (this.peek().type === "Operator" && this.peek().value === "|") {
                this.advance();
            }
            const variantName = this.consume("UpperId", "Expected variant name").value;
            let payloadType: AST.TypeNode | null = null;
            if (this.peek().type === "Punctuation" && this.peek().value === "(") {
                this.advance(); // '(' を消費

                const types: AST.TypeNode[] = [];
                if (!(this.peek().type === "Punctuation" && this.peek().value === ")")) {
                    do {
                        if (this.peek().type === "Punctuation" && this.peek().value === ")") break;
                        types.push(this.parseType());
                    } while (this.peek().type === "Punctuation" && this.peek().value === "," && this.advance());
                }

                this.consumeValue("Punctuation", ")", "Expected ')' after payload");

                // 要素が1つならそのまま、複数ならタプル型として扱う
                if (types.length === 1) {
                    payloadType = types[0]!;
                } else if (types.length > 1) {
                    payloadType = { kind: "TupleType", elementTypes: types };
                }
            }
            variants.push({ name: variantName, payloadType });
        } while (this.peek().type === "Operator" && this.peek().value === "|");

        return { kind: "AdtDecl", isExport, name: nameToken.value, variants };
    }

    // --- エフェクト定義 ---
    private parseEffDecl(isExport: boolean): AST.Decl {
        this.advance(); // 'eff' を消費
        const nameToken = this.consume("UpperId", "Expected effect name");
        this.consumeValue("Punctuation", "{", "Expected '{'");

        const operations: { name: string, params: { name: string, type: AST.TypeNode }[], retType: AST.TypeNode }[] = [];
        while (!(this.peek().type === "Punctuation" && this.peek().value === "}")) {
            const opName = this.consume("LowerId", "Expected operation name").value;
            this.consumeValue("Punctuation", "(", "Expected '('");

            const params: { name: string, type: AST.TypeNode }[] = [];
            if (!(this.peek().type === "Punctuation" && this.peek().value === ")")) {
                do {
                    if (this.peek().type === "Punctuation" && this.peek().value === ")") break;
                    params.push(this.parseParam());
                } while (this.peek().type === "Punctuation" && this.peek().value === "," && this.advance())
            }
            this.consumeValue("Punctuation", ")", "Expected ')'");

            this.consumeValue("Operator", ":", "Expected ':' for operation return type");
            const retType = this.parseType();

            operations.push({ name: opName, params, retType });

            // 末尾のカンマはスキップ
            if (this.peek().type === "Punctuation" && this.peek().value === ",") this.advance();
        }
        this.consumeValue("Punctuation", "}", "Expected '}'");

        return { kind: "EffectDecl", isExport, name: nameToken.value, operations };
    }

    // --- 名前付きハンドラ定義 (let Name = handler ...) ---
    private parseHandlerDecl(isExport: boolean = false): AST.Decl {
        this.advance(); // 'let' を消費
        const nameToken = this.consume("UpperId", "Expected handler name");
        this.consumeValue("Operator", "=", "Expected '='");
        this.advance(); // 'handler' を消費
        const effectToken = this.consume("UpperId", "Expected effect name to handle");

        const handler: AST.InlineHandler = { effectName: effectToken.value, cases: [] };

        this.consumeValue("Punctuation", "{", "Expected '{'");
        while (!(this.peek().type === "Punctuation" && this.peek().value === "}")) {
            if (this.peek().type === "Operator" && this.peek().value === "|") this.advance();

            const opName = this.consume("LowerId", "Expected operation name").value;
            this.consumeValue("Punctuation", "(", "Expected '('");

            const params: string[] = [];
            while (!(this.peek().type === "Punctuation" && this.peek().value === ")")) {
                params.push(this.consume("LowerId", "Expected param name").value);
                if (this.peek().type === "Punctuation" && this.peek().value === ",") this.advance();
            }
            this.consumeValue("Punctuation", ")", "Expected ')'");

            // 最後の引数を継続(k)として扱う
            const k = params.pop() || "k";

            this.consumeValue("Operator", "->", "Expected '->'");

            let body: AST.Block;
            if (this.peek().type === "Punctuation" && this.peek().value === "{") {
                this.advance();
                body = this.parseBlock();
            } else {
                // 式が1つの場合はブロックで包む
                body = { statements: [{ kind: "ExprStmt", expr: this.parseExpr() }] };
            }
            
            handler.cases.push({ op: opName, params, k, body });
        }
        this.consumeValue("Punctuation", "}", "Expected '}'");

        return { kind: "HandlerDecl", isExport, name: nameToken.value, handler };
    }

    // 関数宣言のパース
    private parseFnDecl(isExport: boolean = false): AST.Decl {
        this.advance(); // 'fn' を消費

        const nameToken = this.consume("LowerId", "Expected function name");

        this.consumeValue("Punctuation", "(", "Expected '(' after function name");

        // --- 引数のパース ---
        const params: { name: string, type: AST.TypeNode }[] = [];
        if (!(this.peek().type === "Punctuation" && this.peek().value === ")")) {
            params.push(this.parseParam());

            while (this.peek().type === "Punctuation" && this.peek().value === ",") {
                this.advance(); // ',' を消費
                params.push(this.parseParam());
            }
        }
        this.consumeValue("Punctuation", ")", "Expected ')' after function arguments");

        // --- 戻り値の型のパース ---
        this.consumeValue("Operator", "->", "Expected '->' for return type");

        // エフェクトのパース
        const effects: string[] = [];
        if (this.peek().type === "Operator" && this.peek().value === "<") {
            this.advance(); // '<' を消費
            if (!(this.peek().type === "Operator" && this.peek().value === ">")) {
                do {
                    effects.push(this.consume("UpperId", "Expected effect name in function signature").value);
                } while (this.peek().type === "Punctuation" && this.peek().value === "," && this.advance());
            }
            this.consumeValue("Operator", ">", "Expected '>' to close effects");
        }
        const retType = this.parseType();

        this.consumeValue("Punctuation", "{", "Expected '{' to start function body");
        const body = this.parseBlock();

        return {
            kind: "FnDecl",
            isExport,
            name: nameToken.value,
            params,
            effects,
            retType,
            body
        };
    }

    // --- 関数の引数のパース ---
    private parseParam(): { name: string, type: AST.TypeNode } {
        const nameToken = this.consume("LowerId", "Expected parameter name");
        this.consumeValue("Operator", ":", "Expected ':' after parameter name");
        const type = this.parseType();
        return { name: nameToken.value, type };
    }

    // let宣言のパース
    private parseLetStmt(): AST.Stmt {
        this.advance(); // 'let' を消費
        const pattern = this.parsePattern(); // LowerId固定ではなく、タプルなどのパターンを読み込む

        let typeAnnot: AST.TypeNode | null = null;
        if (this.peek().type === "Operator" && this.peek().value === ":") {
            this.advance(); // ':' を消費
            typeAnnot = this.parseType();
        }
        this.consumeValue("Operator", ":=", "Expected ':=' in let statement");
        const init = this.parseExpr();
        return { kind: "Let", name: pattern, typeAnnot, init };
    }

    // var宣言のパース
    private parseVarStmt(): AST.Stmt {
        this.advance(); // 'var' を消費
    
        // varは分配束縛を許さず、単一の変数名(識別子)のみを受け付ける
        const nameToken = this.consume("LowerId", "Expected variable name after 'var'");

        let typeAnnot: AST.TypeNode | null = null;
        if (this.peek().type === "Operator" && this.peek().value === ":") {
            this.advance(); // ':' を消費
            typeAnnot = this.parseType();
        }

        this.consumeValue("Operator", ":=", "Expected ':=' in var statement");
        const init = this.parseExpr();

        return { kind: "Var", name: nameToken.value, typeAnnot, init };
    }

    // --- 型 (TypeNode) のパース ---
    private parseType(): AST.TypeNode {
        const token = this.peek();

        // 小文字または大文字で始まる識別子 (int, string, array, record など)
        if (token.type === "LowerId" || token.type === "UpperId") {
            const typeName = token.value;
            this.advance(); // 型名を消費

            // 1. 直後にカッコ '(' が続く場合は、パラメータ付きの型
            if (this.peek().type === "Punctuation" && this.peek().value === "(") {
                this.advance(); // '(' を消費

                if (typeName === "array") {
                    const elementType = this.parseType();
                    this.consumeValue("Punctuation", ")", "Expected ')' after array types");
                    return { kind: "ArrayType", elementType };
                }
                else if (typeName === "tuple") {
                    const elementTypes: AST.TypeNode[] = [];
                    if (!(this.peek().type === "Punctuation" && this.peek().value === ")" )) {
                        elementTypes.push(this.parseType());
                        while (this.peek().type === "Punctuation" && this.peek().value === ",") {
                            this.advance(); // ',' を消費
                            elementTypes.push(this.parseType());
                        }
                    }
                    this.consumeValue("Punctuation", ")", "Expected ')' after tuple types");
                    return { kind: "TupleType", elementTypes };
                }
                else if (typeName === "record") {
                    const fields: { name: string, type: AST.TypeNode }[] = [];
                    if (!(this.peek().type === "Punctuation" && this.peek().value === ")" )) {
                        do {
                            if (this.peek().type === "Punctuation" && this.peek().value === ")") break;
                            const nameToken = this.consume("LowerId", "Expected field name in record type");
                            this.consumeValue("Operator", ":", "Expected ':' after field name");
                            const fieldType = this.parseType();
                            fields.push({ name: nameToken.value, type: fieldType });
                        } while (this.peek().type === "Punctuation" && this.peek().value === "," && this.advance());
                    }
                    this.consumeValue("Punctuation", ")", "Expected ')' to close record type");
                    return { kind: "RecordType", fields };
                }
                else if (typeName === "map") {
                    const keyType = this.parseType();
                    this.consumeValue("Punctuation", ",", "Expected ',' in map type");
                    const valueType= this.parseType();
                    this.consumeValue("Punctuation", ")", "Expected ')' after map type");
                    return { kind: "MapType", keyType, valueType };
                }
                else{
                    throw new Error(`[Parser Error] Unknown generic type '${typeName}' at line ${token.line}, col ${token.col}`);
                }
            }

            // 2. カッコが続かない場合は基本型
            switch (typeName) {
                case "int": return { kind: "IntType" };
                case "string": return { kind: "StringType" };
                case "bool": return { kind: "BoolType" };
                case "unit": return { kind: "UnitType" };
                default: return { kind: "CustomType", name: typeName };
            }
        }

        throw new Error(`[Parser Error] Expected type at line ${token.line}, col ${token.col}. Found ${token.value}`);
    }

    // ブロック {...} のパース
    private parseBlock(): AST.Block {
        const statements: AST.Stmt[] = [];

        // '}' が来るまで、またはファイルの終わりまで文を読み続ける
        while (this.peek().type !== "EOF" && !(this.peek().type === "Punctuation" && this.peek().value === "}")) {
            statements.push(this.parseStmt());

            // 文の末尾にあるかもしれないセミコロンは読み飛ばす
            if (this.peek().type === "Punctuation" && this.peek().value === ";") {
                this.advance();
            }
        }

        this.consumeValue("Punctuation", "}", "Expected '}' to close block");

        return { statements };
    }

    // --- 文 (Statement) のパース ---
    private parseStmt(): AST.Stmt {
        const token = this.peek();
        
        // 1. キーワードから始まる文(let, var など)
        if (token.type === "Keyword") {
            if (token.value === "let") return this.parseLetStmt();
            if (token.value === "var") return this.parseVarStmt();
            if (token.value === "while") return this.parseWhileStmt();
        }

        // 2. キーワード以外から始まる場合は式(Expression)として解釈
        const expr = this.parseExpr();

        // 3. もし最後に'='があれば代入文(Assign)になる
        if (this.peek().type === "Operator" && this.peek().value === "=") {
            this.advance(); // '=' を消費
            const value = this.parseExpr();
            return { kind: "Assign", target: expr, value };
        }

        // 4. それ以外は式文(ExprStmt)
        return { kind: "ExprStmt", expr };
    }



    // while文のパース
    private parseWhileStmt(): AST.Stmt {
        this.advance(); // 'while' を消費
        
        const condition = this.parseExpr(); // 条件式をパース

        this.consumeValue("Punctuation", "{", "Expected '{' to start while body");
        const body = this.parseBlock(); // ブロックの中身をパース

        return { kind: "While", condition, body };
    }

    //  --- 演算子の優先順位を定義 ---
    private getPrecedence(op: string): number {
        switch (op) {
            case "||": return 1;
            case "&&": return 2;
            case "==": case "!=": return 3;
            case "<": case "<=": case ">": case">=": return 4;
            case "+": case "-": return 5;
            case "*": case "/": return 6;
            default: return 0; // 演算子ではない、あるいは未定義の記号
        }
    }

    // --- 式(Expression) のパース(優先順位の解決) ---
    private parseExpr(minPrecedence: number = 1): AST.Expr {
        // 1. まず左辺(数値や変数、カッコで囲まれた式など)をパースする
        let left = this.parsePrimary();

        // 2. 次のトークンが演算子であり、かつ現在の基準優先順位(minPrecedence)以上ならループ
        while (this.peek().type === "Operator") {
            const opToken = this.peek();
            const precedence = this.getPrecedence(opToken.value);

            if (precedence < minPrecedence) {
                break; // 優先順位が低い演算子がきたら、そこで結合を切る
            }

            this.advance();
            
            // 3. 演算子の右辺をパースする
            // 同じ優先順位の左結合とするため、+1を渡す
            const right = this.parseExpr(precedence + 1);

            // 4. 左辺と右辺をくっつけて新しい左辺にする(木が育っていく)
            left = { kind: "BinaryOp", op: opToken.value, left, right };
        }

        return left;
    }

    // -- 一次式(Primary Expression)のパース ---
    // 変数、数値、単項演算子など、これ以上分割できない最小単位の式
    private parsePrimary(): AST.Expr {
        // 1. まずベースとなる式(変数、数値、カッコ付きの式など)をパースする
        let expr = this.parseBasePrimary();

        // 2. その直後にカッコ'()'などが続く限り、関数呼び出しなどとしてラップし続ける
        while (true) {
            // 関数呼び出し foo()
            if (this.peek().type === "Punctuation" && this.peek().value === "(") {
                expr = this.parseCallArgs(expr);
            }
            // 配列アクセス arr[0]
            else if (this.peek().type === "Punctuation" && this.peek().value === "["){
                this.advance(); // '[' を消費
                const index = this.parseExpr(); // インデックス式をパース
                this.consumeValue("Punctuation", "]", "Expected ']' after array index");

                // 木を成長させる
                expr = { kind: "ArrayAccess", array: expr, index };
            }
            // 3. レコードアクセス record.field または タプルアクセス tuple.0
            else if (this.peek().type === "Operator" && this.peek().value === ".") {
                this.advance(); // '.' を消費
                if (this.peek().type === "Number") {
                    // タプルアクセス (reseult.0 など)
                    const indexToken = this.advance();
                    expr = { kind: "RecordAccess", record: expr, field: indexToken.value};
                } else {
                    const fieldToken = this.consume("LowerId", "Expected field name after '.'");
                    expr = { kind: "RecordAccess", record: expr, field: fieldToken.value };
                }
            }
            else {
                break;
            }
        }
        
        return expr;
    }

    // --- ベースとなる一次式のパース ---
    private parseBasePrimary(): AST.Expr {
        const token = this.peek();

        // 配列リテラル[1, 2, 3]
        if (token.type === "Punctuation" && token.value === "[" ) {
            return this.parseArrayLit();
        }

        // レコードリテラル { x: 10, y: 20 }
        if (token.type === "Punctuation" && token.value === "{") {
            this.advance(); // '{' を消費
            const fields: { name: string, value: AST.Expr }[] = [];
            if (!(this.peek().type === "Punctuation" && this.peek().value === "}")) {
                do {
                    if (this.peek().type === "Punctuation" && this.peek().value === "}") break;
                    const nameToken = this.consume("LowerId", "Expected field name in record");
                    this.consumeValue("Operator", ":", "Expected ':' after field name");
                    const value = this.parseExpr();
                    fields.push({name: nameToken.value, value});
                } while (this.peek().type === "Punctuation" && this.peek().value === "," && this.advance());
            }
            this.consumeValue("Punctuation", "}", "Expected '}' to close record");
            return { kind: "RecordLit", fields };
        }

        // カッコで囲まれた式(expr)、またはタプルリテラル
        if (token.type === "Punctuation" && token.value === "(") {
            if (this.isClosureStart()) {
                return this.parseClosure();
            }

            this.advance(); // '(' を消費
            if (this.peek().type === "Punctuation" && this.peek().value === ")") {
                this.advance();
                return { kind: "TupleLit", elements: [] };
            }
            const expr = this.parseExpr();
            if (this.peek().type === "Punctuation" && this.peek().value === ",") {
                const elements = [expr];
                while (this.peek().type === "Punctuation" && this.peek().value === ",") {
                    this.advance(); // ',' を消費
                    elements.push(this.parseExpr());
                }
                this.consumeValue("Punctuation", ")", "Expected ')' after tuple elements");
                return { kind: "TupleLit", elements };
            } else {
                this.consumeValue("Punctuation", ")", "Expected ')' after expression");
                return expr;
            }
        }

        // if式
        if (token.type === "Keyword" && token.value === "if") {
            return this.parseIfExpr();
        }

        // match式
        if (token.type === "Keyword" && token.value === "match") {
            return this.parseMatchExpr();
        }

        // with式
        if (token.type === "Keyword" && token.value === "with") {
            return this.parseWithExpr();
        }
        
        // 単項演算子 (!, -)
        if (token.type === "Operator" && (token.value === "!" || token.value === "-")) {
            this.advance();
            const expr = this.parsePrimary(); // 連続する単項演算子に対応するためparsePrimaryを呼び出す
            return { kind: "UnaryOp", op: token.value, expr };
        }
        
        // useエフェクトの呼び出し
        if (token.type === "Keyword" && token.value === "use") {
            return this.parseUseExpr();
        }

        // リテラル
        if (token.type === "Number") {
            this.advance();
            return { kind: "IntLit", value: parseInt(token.value, 10) };
        }
        if (token.type === "String") {
            this.advance();
            return { kind: "StringLit", value: token.value };
        }
        if (token.type === "Keyword" && (token.value === "true" || token.value === "false")) {
            this.advance();
            return { kind: "BoolLit", value: token.value === "true" };
        }

        // 識別子
        if (token.type === "LowerId" || token.type === "UpperId") {
            this.advance();
            return { kind: "Identifier", name: token.value };
        }

        throw new Error(`[Parse Error] Unexpected expression token at line ${token.line}, col ${token.col}. Found ${token.value}`);
    }
    
    // クロージャの開始判定 例: (a: int) => ... や () => ...
    private isClosureStart(): boolean {
        if (this.peek(1).value === ")" && this.peek(2).value === "=>") return true;
        if (this.peek(1).type === "LowerId") {
            let i = 1;
            while (this.peek(i).type !== "EOF" && this.peek(i).value !== ")") {
                i ++;
            }
            if (this.peek(i).value === ")" && this.peek(i + 1).value === "=>") return true;
        }
        return false;
    } 

    // クロージャのパース
    private parseClosure(): AST.Expr {
        this.advance(); // '(' を消費
        const params: { name: string, type: AST.TypeNode | null }[] = [];
        if (this.peek().value !== ")") {
            do {
                if (this.peek().value === ")") break;
                const nameToken = this.consume("LowerId", "Expected param name in closure");
                let typeAnnot: AST.TypeNode | null = null;
                if (this.peek().value === ":") {
                    this.advance(); // ':' を消費
                    typeAnnot = this.parseType();
                }
                params.push({ name: nameToken.value, type: typeAnnot });
            } while (this.peek().value === "," && this.advance());
        }
        this.consumeValue("Punctuation", ")", "Expected ')'");
        this.consumeValue("Operator", "=>", "Expected '=>' after closure parameters");

        let body: AST.Expr | AST.Block;
        if (this.peek().value === "{") {
            this.advance(); // '{' を消費
            body = this.parseBlock();
        } else {
            body = this.parseExpr();
        }
        return { kind: "Closure", params, body };
    }

    // --- 関数呼び出しの引数リストをパースする ---
    private parseCallArgs(target: AST.Expr): AST.Expr {
        this.advance(); // '(' を消費

        const args: AST.Expr[] = [];

        // ')' が来るまで引数を区切りで読み込む
        if (!(this.peek().type === "Punctuation" && this.peek().value === ")")) {
            args.push(this.parseExpr()); // 1つ目の引数

            while (this.peek().type === "Punctuation" && this.peek().value === ",") {
                this.advance(); // ',' を消費
                args.push(this.parseExpr()); //2つ目以降の引数
            }
        }

        this.consumeValue("Punctuation", ")", "Expected ')' after function arguments");

        return { kind: "Call", target, args };
    }

    // useエフェクトのパース
    private parseUseExpr(): AST.Expr {
        this.advance(); // 'use' を消費

        // エフェクト名(State)
        const effectToken = this.consume("UpperId", "Expected effect name (e.g. State) after 'use'");
        // ドット(.)
        this.consumeValue("Operator", ".", "expected '.' after effect name");
        //オペレーション名 (set)
        const opToken = this.consume("LowerId", "Expected operation name (e.g. set) after '.'");

        // 引数のカッコ(
        this.consumeValue("Punctuation", "(", "Expected '(' after operation name");

        const args: AST.Expr[] = [];
        // ')' でなければ引数があるとみなしてパース
        if (!(this.peek().type === "Punctuation" && this.peek().value === ")")) {
            args.push(this.parseExpr());
            // 引数が複数ある場合のカンマは今回は省略
        }

        this.consumeValue("Punctuation", ")", "Expected ')' to close arguments");

        return {kind : "Use", effect: effectToken.value, op: opToken.value, args };
    }

    // if式のパース
    private parseIfExpr(): AST.Expr {
        this.advance(); // 'if' を消費

        const condition = this.parseExpr();

        this.consumeValue("Punctuation", "{", "Expected '{' after if condition");
        const thenBlock = this.parseBlock();

        let elseBlock: AST.Block | AST.Expr | null = null;

        if (this.peek().type === "Keyword" && this.peek().value === "else") {
            this.advance(); // 'else' を消費
            
            if (this.peek().type === "Keyword" && this.peek().value === "if") {
                // else ifの場合、再帰的にparseIfExprを呼び出す
                elseBlock = this.parseIfExpr();
            } else {
                // 通常のelseの場合
                this.consumeValue("Punctuation", "{", "Expected '{' after else");
                elseBlock = this.parseBlock();
            }
        }

        return { kind: "If", condition, thenBlock, elseBlock };
    }

// match式のパース
    private parseMatchExpr(): AST.Expr {
        this.advance(); // 'match' を消費

        const target = this.parseExpr(); // 対象となる式をパース

        this.consumeValue("Punctuation", "{", "Expected '{' to start match body");

        const cases: AST.MatchCase[] = [];
        
        // '}' が来るまでループを続ける
        while (!(this.peek().type === "Punctuation" && this.peek().value === "}")) {
            // EOF到達時の無限ループ防止
            if (this.peek().type === "EOF") {
                throw new Error("[Parser Error] Unexpected EOF while parsing match cases.");
            }

            cases.push(this.parseMatchCase());

            // ケース末尾のカンマは省略可能（あれば消費して次へ）
            if (this.peek().type === "Punctuation" && this.peek().value === ",") {
                this.advance();
            }
        }

        this.consumeValue("Punctuation", "}", "Expected '}' to close match body");

        return { kind: "Match", target, cases };
    }

    // --- matchの各ケース (pattern -> body) のパース---
    private parseMatchCase(): AST.MatchCase {
        // オプショナルなパイプを読み飛ばす
        if (this.peek().type === "Operator" && this.peek().value === "|") {
            this.advance();
        }

        // パターンをパース
        const pattern = this.parsePattern();

        // ガード条件 (if cond) のパース (ASTにguardが定義されているため対応)
        let guard: AST.Expr | null = null;
        if (this.peek().type === "Keyword" && this.peek().value === "when") {
            this.advance(); // 'when' を消費
            guard = this.parseExpr();
        }

        this.consumeValue("Operator", "->", "Expected '->' after match pattern");

        // body はブロック '{}' か、単一の式のいずれかを受け入れる
        let body: AST.Expr | AST.Block;
        if (this.peek().type === "Punctuation" && this.peek().value === "{") {
            this.advance(); // '{' を消費
            body = this.parseBlock();
        } else {
            body = this.parseExpr();
        }

        return { pattern, guard, body };
    }

    // with式のパース
    private parseWithExpr(): AST.Expr {
        this.advance(); // 'with' を消費
        let handler: AST.Expr | AST.InlineHandler;

        if (this.peek().type === "Keyword" && this.peek().value === "handler") {
            // インラインハンドラ
            this.advance(); // 'handler' を消費
            const effectName = this.consume("UpperId", "Expected effect name").value;
            const cases: { op: string, params: string[], k: string, body: AST.Block }[] = [];

            this.consumeValue("Punctuation", "{", "Expected '{' to start handler cases");
            while (!(this.peek().type === "Punctuation" && this.peek().value === "}")) {
                if (this.peek().type === "Operator" && this.peek().value === "|") this.advance();
                
                const opName = this.consume("LowerId", "Expected op name").value;
                this.consumeValue("Punctuation", "(", "Expected '('");
                const params: string[] = [];
                while (!(this.peek().type === "Punctuation" && this.peek().value === ")")) {
                    params.push(this.consume("LowerId", "Expected param name").value);
                    if (this.peek().type === "Punctuation" && this.peek().value === ",") this.advance();
                }
                this.consumeValue("Punctuation", ")", "Expected ')'");

                const k = params.pop() || "k"; // 最後の引数を継続(k)として扱う
                this.consumeValue("Operator", "->", "Expected '->'");

                let body: AST.Block;
                if (this.peek().type === "Punctuation" && this.peek().value === "{") {
                    this.advance(); // '{' を消費
                    body = this.parseBlock();
                } else {
                    body = { statements: [{ kind: "ExprStmt", expr: this.parseExpr() }] };
                }
                cases.push({ op: opName, params, k, body });
            }
            this.consumeValue("Punctuation", "}", "Expected '}' to close handler cases");
            handler = { effectName, cases };
        } else {
            // 定義済みハンドラの呼び出し
            handler = this.parseExpr();
        }

        this.consumeValue("Punctuation", "{", "Expected '{' for with body");
        const body = this.parseBlock();

        return { kind: "With", handler, body };
    }

    // --- パターンのパース ---
    private parsePattern(): AST.Pattern {
        const token = this.peek();

        // 1. ワイルドカード '_'
        if (token.type === "LowerId" && token.value === "_") {
            this.advance();
            return { kind :"PatWildcard" };
        } 

        // 2. 変数束縛
        if (token.type === "LowerId") {
            this.advance();
            return { kind: "PatId", name: token.value };
        }

        // 3. コンストラクタ 'Ok', 'None', 'Click(x, y)' など
        if (token.type === "UpperId") {
            this.advance();
            let payload: AST.Pattern | null = null;
            
            if (this.peek().type === "Punctuation" && this.peek().value === "(") {
                this.advance(); // '(' を消費
                
                const elements: AST.Pattern[] = [];
                if (!(this.peek().type === "Punctuation" && this.peek().value === ")")) {
                    do {
                        if (this.peek().type === "Punctuation" && this.peek().value === ")") break;
                        elements.push(this.parsePattern());
                    } while (this.peek().type === "Punctuation" && this.peek().value === "," && this.advance());
                }
                
                this.consumeValue("Punctuation", ")", "Expected ')' after constructor pattern");
                
                // 要素が1つならそのまま、複数ならタプルパターンとして扱う
                if (elements.length === 1) {
                    payload = elements[0]!;
                } else if (elements.length > 1) {
                    payload = { kind: "PatTuple", elements };
                }
            }
            return { kind : "PatConstructor", name: token.value, payload };
        }

        // 4. リテラルパターン (数値、文字列、真偽値)
        if (token.type === "Number") {
            this.advance();
            return { kind: "PatLit", value: parseInt(token.value, 10)};
        }
        if (token.type === "String") {
            this.advance();
            return { kind: "PatLit", value: token.value };
        }
        if (token.type === "Keyword" && (token.value === "true" || token.value === "false")) {
            this.advance();
            return { kind: "PatLit", value: token.value == "true" };
        }

        // 5. タプルパターン '(x, y)'
        if (token.type === "Punctuation" && token.value === "(") {
            this.advance();
            const elements: AST.Pattern[] = [];
            if (!(this.peek().type === "Punctuation" && this.peek().value === ")")) {
                elements.push(this.parsePattern());
                while (this.peek().type === "Punctuation" && this.peek().value === ",") {
                    this.advance(); // ',' を消費
                    elements.push(this.parsePattern());
                }
            }
            this.consumeValue("Punctuation", ")", "Expected ')' after tuple pattern");
            return { kind: "PatTuple", elements };
        }

        throw new Error(`[Parser Error] Expected pattern at line ${token.line}, col ${token.col}. Found ${token.value}`);
    }

    // 配列リテラルのパース
    private parseArrayLit(): AST.Expr {
        this.advance(); // '[' を消費

        const elements: AST.Expr[] = [];
        
        // ']' が来るまで要素をカンマ区切りで読み込む
        if (!(this.peek().type === "Punctuation" && this.peek().value === "]")) {
            elements.push(this.parseExpr()); // 1つ目の要素

            while (this.peek().type === "Punctuation" && this.peek().value === ",") {
                this.advance(); // ',' を消費
                elements.push(this.parseExpr()); // 2つ目以降の要素
            }
        }

        this.consumeValue("Punctuation", "]", "Expected ']' to close array");
        return { kind: "ArrayLit", elements };
     }
}