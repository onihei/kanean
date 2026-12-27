# 官製様式のテンプレート PDF

申告書類の PDF は、国税庁が配布する様式に帳簿の数値を書き込んで作る。ここにあるのは、その背景にする様式。
出典はすべて国税庁ホームページ（政府標準利用規約に準拠し、出典を示せば複製・改変・再配布できる）。

| ファイル | 様式 | 使う年分 | 出典 |
|---|---|---|---|
| `kakutei_r07.pdf` | 確定申告書 第一表・第二表 | 令和7年分 | `…/yoshiki/01/shinkokusho/pdf/r07/01.pdf` |
| `kakutei_r08.pdf` | 同上 | 令和8年分以降 | `…/yoshiki/01/shinkokusho/pdf/r08/01.pdf` |
| `aoiro_r05.pdf` | 青色申告決算書（一般用）4ページ | 令和5〜7年分 | `…/yoshiki/01/shinkokusho/pdf/r07/10.pdf` |
| `aoiro_r08.pdf` | 同上 | 令和8年分以降 | `…/yoshiki/01/shinkokusho/pdf/r08/10.pdf` |
| `shohi_r08.pdf` | 消費税の申告書 第一表（簡易課税用・一般用）・第二表・付表6 | 令和5〜8年分 | `…/951225/pdf/youshiki_008.pdf`・`003`・`010`・`029` |
| `shohi_fuhyo_kani.pdf` | 付表4-3・付表5-3 | 令和5〜8年分 | `…/951225/pdf/youshiki_027.pdf`・`028` |

所得税の様式は https://www.nta.go.jp/taxes/shiraberu/shinkoku/yoshiki/01/shinkokusho/pdf/ 、消費税の様式は
https://www.nta.go.jp/law/tsutatsu/kobetsu/kansetsu/951225/pdf/ の下にある。

消費税の令和9年分は、飲食料品の税率 1%（令和9年4月〜）の欄が加わり、第一表・第二表・付表がすべて変わる
（令和8年12月に様式案が公表された）。同じ欄に書き込めないので、確定した様式を入れるまでは令和9年分の PDF を作らない。

どの年分にどのファイルを使うかと、欄の位置（様式画像の px）は `src/pdf/templates/{kakutei,aoiro,shohi}.ts` が持つ。

## 様式が改まったとき

配布 PDF は暗号化されていて pdf-lib では開けない。ページ全体が1枚の画像なので、画像を取り出して PDF を作り直す
（poppler の `pdfimages` が要る。アプリの実行には不要）。

```sh
cd packages/server
node scripts/build-form-templates.mjs assets/forms/kakutei_r08.pdf 01.pdf
# 白黒の様式は --gray を付けると小さくなる。複数の PDF を渡すと、その順に1つにまとまる
node scripts/build-form-templates.mjs --gray assets/forms/shohi_r08.pdf \
  youshiki_008.pdf youshiki_003.pdf youshiki_010.pdf youshiki_029.pdf
```

作り直したら、罫線の位置を実測して `src/pdf/templates/` の座標を合わせ、国税庁の「記載例」と同じ数値で描いて見比べる。
様式を持たない年分は、似た様式に書き込まず 422（「令和N年分の…の様式には対応していません」）を返す。
