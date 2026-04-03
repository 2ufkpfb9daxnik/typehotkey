import { Lexer } from "./lexer.js";
import * as fs from "fs";

console.log("1. スクリプト開始");

try {
    console.log("2. test.thk を読み込みます...");
    const code = fs.readFileSync("test.thk", "utf-8");
    console.log("3. ファイル読み込み成功！文字数:", code.length);

    console.log("4. Lexerを初期化します...");
    const lexer = new Lexer(code);

    console.log("5. トークン化を開始します...");
    const tokens = lexer.tokenize();

    console.log("6. トークン化完了！トークン数:", tokens.length);
    // トークンを別ファイルに書き出す
    fs.writeFileSync("lexer.test.json", JSON.stringify(tokens, null, 2), "utf-8");
    console.log("トークンを lexer.test.json に書き出しました");
} catch (e) {
    console.error("エラーが発生しました:", e);
}