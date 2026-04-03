# 構文

名前は必ず英小文字から始まる

## コメント

- 行コメント: // 以降が無視されます。
- ブロックコメント: /* と */ で囲まれた範囲が無視されます。

## モジュールシステム

ファイル間でコードを分割・再利用するための仕組みです。トップレベル宣言の修飾子として使用します。

エクスポート:
外部のファイルから参照可能にする要素には export を前置します。
export fn add(a: int, b: int) -> int { a + b }
export type Option = Some(int) | None

インポート:
他のファイルで定義された要素を取り込みます。ファイルの先頭付近に記述します。
import { add, Option } from "./math"

## トップレベル宣言

ファイルの一番外側に書ける要素です。末尾の;は改行があれば省略可能です。

- FFI宣言: AHK関数を型付きでインポートします。
実行時はAHKのグローバル環境やシステムに依存するため、純粋性を損なう操作として扱われます。
ffi fn 関数名(引数名: 型, ...) -> 戻り値の型

- ADT定義: 再帰的な構造も可能なバリアント型。
type 型名 = コンストラクタ(内包する型) | コンストラクタ(内包する型)
例: // パターン1: 1行で簡潔に書く（Option型など）
type Option = Some(int) | None
// パターン2: パイプで並べる（イベントの定義など）
type MouseEvent =
    | Click(int, int)   // ペイロードが複数の場合はカンマ区切り
    | Move(int, int)
    | Scroll(int)
    | RClick            // ペイロードなし（Unit）
// パターン3: 再帰的な定義（木構造など、自身を内包する定義）
type Tree =
    | Leaf(int)
    | Node(Tree, Tree)

- エフェクトのエイリアス
type IO = <Window, Console, File, ...>
などのように複数のエフェクトに名前をつけることもできます。

- エフェクト定義: 複数の操作（オペレーション）を束ねます。
eff エフェクト名 {
    オペレーション名(引数名: 型): 戻り値の型,
    ...
}

- ハンドラ定義: handler エフェクト名 { |op(引数, 継続k) -> ... } で、エフェクトのオペレーションを実装します。
// 名前付きハンドラの定義（分離型）
let MyWindowHandler = handler Window {
    // | オペレーション(引数, 継続k) -> 処理
    | wait_active(title, k) -> {
        ffi_win_wait_active(title)
        k(unit) // 終わったら「しおり(k)」の場所から再開する
    }
    | close(title, k) -> {
        let success = ffi_win_close(title)
        k(success) // AHKの実行結果を元の場所に返す
    }
}

- 関数:
fn 関数名(引数名: 型) -> <(あるなら)エフェクトの型> 戻り値の型 { ... }
ブロックの最後に評価された式が暗黙的に関数の戻り値となります（明示的な return 構文はありません）。早期リターンが必要な場合は専用のエフェクトを定義して表現します。
例: fn add(a: int, b: int) -> int { a + b }

- クロージャ (無名関数):
(引数名: 型) => 式 または { ブロック }
例: (a: int, b: int) => a + b

## ブロック内部（文と式）

1行に複数の文を書く場合は ; で区切ります。

- 変数宣言:
let 変数名: 型 := 式 (不変)
var 変数名: 型 := 式 (可変)
なお型推論するときは、: 型 を省略できます。
例: let x := 10
var name := "Alice"

- 代入:
変数名 = 式
再代入は純粋性を損なうため、コンパイラの型検査において状態変更（ `<Mut>` など）のエフェクトとして厳密に管理されます。実行時にはAHKのネイティブな代入としてコンパイルされます。

- タプル
型: (型1, 型2, ...) - 異なる型を固定長でまとめる、破壊的変更ができない
let result: tuple(int, string) := (200, "OK")
let code := result.0  // .数字 で要素にアクセス
let (status, msg) := result // 分配束縛も可能

- 配列
型: array(型) で、[その型の要素, ...]
let arr: array(int) := [1, 2, 3]
arr[0] = 10 // 破壊的変更。型検査において副作用として扱われます。

- レコード
名前: record(キー名: 型, ...) で、 { キー名: 値, ... }
AHKv2の Object ({}) にコンパイルされる
let user: record(name: string, age: int) := { name: "Alice", age: 20 }
user.age = 21 // 破壊的変更。型検査において副作用として扱われます。

- map
型: map(キーの型, 値の型) (動的にキーが増減する辞書)で、AHKv2の Map にコンパイルされる
let dict: map(string, int) := ffi_map_create()
辞書の要素操作も副作用として扱われます。

- 演算子と文字列結合
`+`, `-`, `*`, `/` などの算術演算子は `int` 型専用です。`+` 演算子による文字列の結合や暗黙の型変換は許容されていません。文字列を結合する場合は、標準ライブラリ（またはFFI）の関数（例: `concat` や `to_string`）を使用します。

- whileループ
while 条件式 { ブロック }
型チェッカは、while ループの「条件式」または「ブロック内部」のいずれかに、少なくとも1つ以上のエフェクト（再代入や破壊的変更、use による副作用の呼び出し）が含まれていることを要求します。副作用が一切存在しない純粋なループはコンパイルエラーとなります。

- if式
if 条件式 { 真のブロック } else { 偽のブロック }
if式は値を返す式であるため、以下のように変数への代入や、他の式の一部として使用できます。
let max := if a > b { a } else { b }

- パターンマッチ式: 深いパターンマッチ(ネストした分解)をサポート
let result_msg = match res {
    | Ok(val) when val > 0 -> concat("Positive: ", to_string(val))
    | Ok(val)              -> concat("Zero or Negative: ", to_string(val))
    | Err(e)               -> concat("Error: ", e)
}

- エフェクト呼び出し: use キーワードを必須にして、関数呼び出しと区別します。
fn increment() -> < State > unit {
    // エフェクトを「使う」
    let current = use State.get()
    use State.set(current + 1)
}
fn open_notepad() -> < Window >  unit{
    use Window.wait_active("無題 - メモ帳")
}

- ハンドラの適用: withで、定義済みのハンドラを適用
fn main() -> unit {
    with MyWindowHandler {
        open_notepad()
        ffi_send("Hello")
    }
}
あるいは、以下のインライン版を使う
fn main() -> unit {
    var count := 0
    // with の直後に handler ... を直接書く
    with handler State {
        | get(k)    -> k(count)
        | set(v, k) -> { count = v; k(unit) }
    } {
        increment()
        increment()
    }
    ffi_msgbox(concat("Final count: ", to_string(count)))
}

## セミコロンの扱い

他でも書いているが、セミコロンは文の終端記号ではなく、「文や式を同一行内で区切るためのセパレータ」として機能する。

- `fn`, `type`, `eff`, `let`, `var`, `use`, `while`, `match` などのキーワードで新しい宣言や文が始まる場合、改行の有無にかかわらずセミコロンは完全に省略可能である。
- ただし、ブロック内部で代入式（`x = 1`）や関数呼び出し（`k(unit)`）などを1行に複数連続して記述する場合のみ、境界を明示するために `;` が必須となる。