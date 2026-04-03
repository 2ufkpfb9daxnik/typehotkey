import { Lexer } from "./lexer.js";
import { Parser } from "./parser.js";
import { TypeChecker } from "./typechecker.js";
import { Desugarer } from "./desugarer.js";
import * as fs from "fs";

console.log("1. 平坦化(Desugar)テスト開始");

try {
    console.log("2. test.thk を読み込みます...");
    const code = fs.readFileSync("test.thk", "utf-8");
    
    console.log("3. Lexer -> Parser で AST を構築します...");
    const lexer = new Lexer(code);
    const ast = new Parser(lexer.tokenize()).parseProgram();

    console.log("4. TypeChecker で型検査を実行します...");
    const typeChecker = new TypeChecker();
    typeChecker.checkProgram(ast);
    console.log(" -> 型検査パス！");

    console.log("5. Desugarer でパターンマッチとADTの平坦化を開始します...");
    const desugarer = new Desugarer();
    const desugaredAst = desugarer.desugarProgram(ast);
    console.log(" -> 平坦化完了！");

    // 平坦化されたASTを別ファイルに書き出す
    fs.writeFileSync("desugarer.test.json", JSON.stringify(desugaredAst, null, 2), "utf-8");
    console.log("6. 🎉 変換後のASTを desugarer.test.json に書き出しました。");
    console.log("   (match式がifの連鎖になり、Ok(10)が{_tag: 'Ok', payload: 10}に変換されているか確認してください)");

} catch (e) {
    console.error("\n❌ エラーが発生しました:\n");
    console.error(e instanceof Error ? e.message : e);
}