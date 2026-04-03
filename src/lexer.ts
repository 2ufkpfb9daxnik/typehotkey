export type TokenType = 
    | "Keyword"     // fn, let, var, type, eff, handler, use, with, match, while, export, import, ffi, return
    | "LowerId"     // 変数名、関数名、キーワード候補
    | "UpperId"     // 型名、エフェクト名、コンストラクタ名
    | "Number"      // 123
    | "String"      // "hello"
    | "Punctuation" // カッコやカンマなど構造を決める記号
    | "Operator"    // 演算子
    | "EOF";        // 入力の終わり

export interface Token {
    type: TokenType;
    value: string;
    line: number;
    col: number;
}

const KEYWORDS = new Set([
    "fn", "let", "var", "type", "eff", "handler", "use", "with", "match", "while", "export", "import", "ffi", "return", "true", "false", "if", "else", "when"
])

export class Lexer {
    private pos: number = 0;
    private line: number = 1;
    private col: number = 1;

    constructor(private input: string) {}

    // 現在の文字を取得
    private peek(offset: number = 0): string{
        if (this.pos + offset >= this.input.length) return "\0";
        return this.input[this.pos + offset] ?? "\0" ;
    }

    // 1文字進める
    private advance(): string {
        const char = this.peek();
        this.pos++;
        if (char === "\n") {
            this.line++;
            this.col = 1;
        } else {
            this.col++;
        }
        return char;
    }

    // 空白とコメントのスキップ
    private skipWhitespaceAndComments() {
        while (true) {
            const c = this.peek();
            if (/\s/.test(c)) {
                this.advance();
            } else if (c === "/" && this.peek(1) === "/") {
                // 行コメント : 改行まで進める
                while (this.peek() !== "\n" && this.peek() !== "\0") {
                    this.advance();
                }
            } else if (c === "/" && this.peek(1) === "*") {
                // ブロックコメント
                this.advance(); this.advance(); // "/*" をスキップ
                
                while (!(this.peek() === "*" && this.peek(1) === "/") && this.peek() !== "\0") {
                    this.advance();
                }
                if (this.peek() !== "\0") {
                    this.advance(); // '*' を消費
                    this.advance(); // '/' を消費
                }
            } else {
                break;
            }
        }
    }

    // メインのトークン切り出し処理
    public nextToken(): Token {
        this.skipWhitespaceAndComments();

        if (this.pos >= this.input.length) {
            return { type: "EOF", value: "", line: this.line, col: this.col };
        }

        const startLine = this.line;
        const startCol = this.col;
        const char = this.peek();

        // 1. 小文字 または _ で始まる識別子 (変数・関数・キーワード)
        if (/[a-z_]/.test(char)) {
            let value = "";
            // 2文字目以降は英大文字・英小文字・数字・アンダースコアを許可
            while (/[a-zA-Z0-9_]/.test(this.peek())) {
                value += this.advance();
            }
            const type = KEYWORDS.has(value) ? "Keyword" : "LowerId";
            return { type, value, line: startLine, col: startCol };
        }

        // 2. 大文字で始まる識別子 (型、エフェクト、コンストラクタ)
        if (/[A-Z]/.test(char)) {
            let value = "";
            // 2文字目以降は英大文字・英小文字・数字・アンダースコアを許可
            while (/[a-zA-Z0-9_]/.test(this.peek())) {
                value += this.advance();
            }
            return { type: "UpperId", value, line: startLine, col: startCol };
        }

        // 3. 数値(整数)
        if (/[0-9]/.test(char)) {
            let value = "";
            while (/[0-9]/.test(this.peek())) {
                value += this.advance();
            }
            return { type: "Number", value, line: startLine, col: startCol};
        }

        // 4. 文字列("...")
        if (char === '"') {
            let value = "";
            this.advance(); // 最初の " をスキップ
            while (this.peek() !== '"' && this.peek() !== "\0") {
                value += this.advance();
            }
            if (this.peek() === '"') this.advance(); // 最後の " をスキップ
            return { type: "String", value, line: startLine, col: startCol };
        }

        // 5. カッコやカンマなどの構造を決める記号
        // 1文字ずつ独立して切り出す
        if ("(){}[],;".includes(char)) {
            return { type: "Punctuation", value: this.advance(), line: startLine, col: startCol };
        }

        // 6. 演算子
        // 記号が連続しているならひとまとめに切り出す
        if (/[+\-*/=<>&|.:]/.test(char)) {
            let value = "";
            while (/[+\-*/=<>!&|.:]/.test(this.peek())) {
                value += this.advance();
            }
            return { type: "Operator", value, line: startLine, col: startCol };
        }

        // 7. 予期せぬ文字（字句解析エラーの明確化）
        const errorMsg = 
            `\n[Lexer Error] Unexpected character encountered.\n` +
            `  Line: ${startLine}, Column: ${startCol}\n` +
            `  Character: '${char}' (CharCode: ${char.charCodeAt(0)})\n` +
            `  Hint: TypeHotkeyの字句解析器が認識できない文字（全角スペースなど）が含まれています。`;
            
        throw new Error(errorMsg);
    }
    // 全トークンを一気に取得する
    public tokenize(): Token[] {
        const tokens: Token[] = [];
        let token = this.nextToken();
        while (token.type !== "EOF") {
            tokens.push(token);
            token = this.nextToken();
        }
        tokens.push(token); // EOFを含める
        return tokens;
    }
}