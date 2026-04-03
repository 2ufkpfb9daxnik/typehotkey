# typehotkey - AutoHotKeyにトランスパイルされる静的型付きエフェクトハンドラを持つ関数型言語

(JavasScript->TypeScriptを踏まえて、AutoHotKey->)TypeHotKey

現状はtest.thkに書いているコード以外を検証していません

AutoHotKeyは超副作用マシマシで書くことになるため、エフェクトハンドラと相性がいいと思いました

が、大変だということが分かったので、多相型や型クラスなどはありませんし、型推論も微妙なところまでしかしておりません

そのうちパーサコンビネータでちゃんと書いてほかもいろいろちゃんとしたいですねえ

## トランスパイル

Node.js環境が必要です

.thk ファイルを .ahk ファイルに変換します。

```Bash
npm run thk test.thk

# 出力先を指定する場合
npm run thk src/test.thk output.ahk
```
