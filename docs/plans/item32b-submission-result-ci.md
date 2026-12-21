# 項目32B 提出結果150件の分離
基準 main bb96e5344a1702e80e86d0ebd5b0e5275f956900 / tree 6a394d8c6e8097bce9ac74c2a481ecc2620bb76b。最新main同一確認済み。独立clone C:/workspace/sbkb-development-ci-32b / codex/ci-submission-result-32b。
## 実装
stage1-prototype.ymlのみ。合成7工程+提出150件のうち最後の工程をsubmission-result-regressionsへ移動。checkout、Node22、npm cache key、npm ci、Chromium、API_PROXY_TARGET、全件指定、ソースを維持。Linuxのみ短一意TMPDIR/TMP/TEMPを作成しEXITで片付ける。出力は既存RUNNER_TEMPに保持。資格永続化を新規ジョブではfalse。集約needs/env/printf/全success連言を追加。既存8ジョブID、時間制限、mock70、製品/回帰本体を保持。新規上限15分（正式ログ25件で準備込み最大623.8秒、8ジョブ成功3回P95 623.3秒の参考値。12分は余裕96.2秒/13.4%、15分276.2秒/30.7%、20分576.2秒/48.0%。15分採用）。
## 検証
正式ログの150名とソースループ順序・型別40/41/69・集合の完全一致。合成7工程と既存他ジョブの構造比較。8必須結果の二値全256組と異常値/欠落57組（313ケース）実シェル。専用Windows/LinuxでA基準、B残7、C150、資源十分でD並列。全ケースの結果JSON・ログキーと期待manifestを照合。環境ごとのsetup、テスト、終了、CPU/RSS/ディスクを記録。テンポラリprofileとport、失敗時exit/片付けを検証する。高負荷は共通FileShare.Noneロック取得後、他担当優先で工程単位に区切る。
## 復旧
Gitの変更履歴を作らず候補を保存。必要時は自身のCI定義差分を基準から復元し、元の合成8工程、7回帰集約を復元できる。GitHub反映は項目28/31/30が正式統合後の最新mainで再評価し別承認。既存ブランチ/研究データを保持する。

## 進捗（静的候補確定時点）
正式mainログ150件のキーと順序、型別40/41/69、既存7工程・他6回帰の同一性、全8必須回帰の集約判定313ケース（実Bash）、正常・非ゼロ・子非ゼロ・片付け失敗の4シェルケースに成功。ローカル高負荷実測は共通ロックの長時間利用に伴うユーザー判断で別工程。実ブラウザー描画、実Vite/Chromium故障注入、CPU/RSS/ディスク計測、独立A/B/C/Dは未実施。正式公開前に再検証する。
