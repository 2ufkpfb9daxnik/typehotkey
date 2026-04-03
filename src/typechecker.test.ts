import { Lexer } from "./lexer.js";
import { Parser } from "./parser.js";
import { TypeChecker } from "./typechecker.js";
import * as fs from "fs";

console.log("1. 型検査(Type Checking)テスト開始");

try {
    console.log("2. test.thk を読み込みます...");
    const code = fs.readFileSync("test.thk", "utf-8");
    
    console.log("3. Lexerでトークン化を開始します...");
    const lexer = new Lexer(code);
    const tokens = lexer.tokenize();

    console.log("4. ParserでASTの構築を開始します...");
    const parser = new Parser(tokens);
    const ast = parser.parseProgram();
    console.log(" -> AST構築完了！");

    console.log("5. TypeCheckerで型検査・エフェクト検証を開始します...");
    const typeChecker = new TypeChecker();
    typeChecker.checkProgram(ast);

    console.log("6. 🎉 型検査完了！型エラーおよび未処理のエフェクトはありません。");

} catch (e) {
    // TypeChecker が投げた見やすいエラーメッセージをそのまま出力する
    console.error("\n❌ トランスパイルエラーが発生しました:\n");
    console.error(e instanceof Error ? e.message : e);
}