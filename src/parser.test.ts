import { Lexer } from "./lexer.js";
import { Parser } from "./parser.js";
import * as fs from "fs";

console.log("1. スクリプト開始");

try {
    console.log("2. test.thk を読み込みます...");
    const code = fs.readFileSync("test.thk", "utf-8");
    console.log("3. ファイル読み込み成功！文字数:", code.length);

    console.log("4. Lexerでトークン化を開始します...");
    const lexer = new Lexer(code);
    const tokens = lexer.tokenize();
    console.log("5. トークン化完了！トークン数:", tokens.length);

    console.log("6. ParserでASTの構築を開始します...");
    const parser = new Parser(tokens);
    const ast = parser.parseProgram();

    console.log("7. AST構築完了！");
    
    // ASTを別ファイルに書き出す
    fs.writeFileSync("parser.test.json", JSON.stringify(ast, null, 2), "utf-8");
    console.log("8. ASTを parser.test.json に書き出しました");

} catch (e) {
    console.error("エラーが発生しました:", e);
}