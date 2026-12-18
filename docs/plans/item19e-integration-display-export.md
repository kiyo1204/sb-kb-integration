# 項目19E　研究JSON・Excelへの統合マップ実験条件の追加

対象は基準コミット `c15903a745f775221cf2dafd25395ba1304008f5`、ツリー `1ae07098aa528172b1af20dbe922c001e242d333` と19Aの17ファイル。独立作業ツリーで引継ぎマニフェストの原本・基準blob・コピー後のSHA-256を照合した。本書は調査と承認用の設計案。

## 1. 目的

参加者のSessionから、実施作成時に固定した統合マップのキット表示方式とKB由来ノードの色分け方式を識別できるようにする。出力は実施への割当条件を表す。閲覧、キット取り込み、色が実際に描画されたこと、提出、活動完了は各記録の意味に従う。19Aで保存された明示設定は開始が制限されることがあるため、設定が出力されたことだけで参加者が当該条件を体験したとは判断できない。

## 2. 現在の研究出力仕様

| 経路 | 取得元・結合・件数と順序 | 版・実験条件と対象 |
| --- | --- | --- |
| 個別 `GET /api/research/sessions/:sessionId/export` | `index.ts` → `buildSessionRawExport`。Session 1件。 `session.id` と `research_session_ids.pseudonym`。本編は所属行→実施→固定カタログ版・教材版を照合する。Stageは順序番号とID、マップ・履歴は既存の整列処理。 | STAGE1_4＝1、STAGE1_6＝2、STAGE1_5＝3、SBKB_INTEGRATION_V1＝4。旧3方式には `experiment` がなく、完了条件がある。本編は適格な進行中・終了済み等を含み、`experiment` に実施ID、教材、期限モード、区分、KBスキップを持つ。明示Sessionのリハーサルは既存条件で可。 |
| 実施 `/api/research/experiment-runs/:runId/research[.json]` | `experiment-research.ts`。実施1件と適格な登録Session 0〜N件。登録時刻・Session ID順。共通の個別生成処理で固定教材と所属・区分を再確認。 `run.id` と各 `sessions[].experiment.runId`、Session IDと仮名で照合する。 | `sbkb-integration-research-v1`、各Sessionの版は4。 `run` に状態、期限モード、区分、登録数など。実施指定の通常・リハーサルを収録。 |
| マップ状態CSV | 実施 `research.csv` と個別 `/api/research/stage1/sessions/:sessionId/map-states.csv`。保存マップごとの行、統合開始・受理提出の状態行。マップなしの場合は欠測行。実施ID・Session ID・仮名・Map ID・`point` で照合。 | 18列、固定順。先頭は `outputContract,protocolKey,runId,materialVersionId,sessionId,pseudonym`。上記対象選択を継承。 |
| 個別分析JSON・履歴・操作ログ | `stage1-analysis.ts`。 `/api/research/stage1/sessions/:sessionId/analysis` が個別出力から `experiment` を抜粋し、履歴・評価・メモ等を組み立てる。マップ履歴はSession／Mapを照合。個別生JSONの `maps[].operationLogs` が操作履歴本体のJSON経路。 `operations.csv` は既定27列で、マップ内履歴とイベント由来行を既存順で出力。 | 分析JSONは本編 `outputContract` を再利用し独立した出力版は付けない。操作レコードの `schemaVersion` は記録されたイベント版。個別指定のリハーサルは既存対象。 |
| 評価・メモ・特徴量 | `stage1-analysis.ts`。 `evaluations.csv`・`reflections.csv` はSessionを確認し、記録を作成時刻・ID順に出す。 `features.csv` は旧STAGE1_4の適格Sessionから1行。 `descriptive-features[.csv]` はSTAGE1_5の別経路。 | 生成元・プロトコルごとの固定列と行定義。19Eの条件は旧形式には存在しない。 |
| 研究用Excel `research.xlsx` | `research-workbook.ts`。実施1件。 `Overview` の `key,value` が実施メタデータ、`Map_States` の `sessionId,pseudonym,runId` と他シートの `session_id` 等が結合点。Events・用途別・分析表は既存イベント順で絞り込む。Session 0件の実施はイベント0件。 | 11シート。順序は Overview、Events、Map_Operations、Activity_Times、Map_States、Operations、System_Events、Researcher_Events、SB_Analysis、KB_Analysis、Integration_Analysis。Map_States 18列、Operations 27列。Overviewに契約名・実施区分・期限モード・Session/イベント数等。明示指定の通常・リハーサルを収録。 |
| 閲覧用操作ログExcel `operation-log.xlsx` | `readable-operation-workbook.ts`。操作ログ一覧／全イベント／操作ログ詳細の3シート。詳細の `session_id` で同名仮名を照合。実施指定、ラベル秘匿化、既存イベント順。 | 独立した3シート契約。リハーサルの通常提出・KBスキップを含む。リハーサルのファイル名を維持する。 |
| 研究イベント出力 | `event-export-routes.ts` → サービス・抽出SQL。旧 `map_operation_logs` と `research_events` の投影。Session順、ストリーム・Map・連番・イベントIDで整列。ファイル内の `event_id` と `session_id/learner_id` が結合点。用途別CSVは共通30列＋用途別列。同じイベントが複数の用途別ファイルに入る。 | ZIPの `export_schema_version=3` と各イベントの `schema_version` は独立。JSON、CSV、manifest、辞書。明示run/Session選択のみリハーサルを含め得る。仮名だけの絞り込みはリハーサル許可を付与しない。 |
| セッション一覧・その他 | `/api/research/stage1/sessions` は作成時刻・ID降順。明示実施選択では所属・区分を返す。提出マップ比較・画像ZIPは実施JSONの既存IDと座標を参照する。R05は専用の実行・保管経路。 | 指定なしの一覧・イベントは従来の研究対象。R05、提出画像とそのCSVは今回の契約改訂の対象外。 |

スコープの基準は [research-session-scope.ts](../../backend/src/research-session-scope.ts)。取消は常に除外。リハーサルおよび通常扱いに残る旧KBスキップは指定なしの研究集計から除外し、後者は通常実施・個別を指定しても含めない。前者は既存の明示run/Session指定で扱う。別々に取得したファイルは、その間に参加者やイベントが増えれば件数が変わる。比較検証は固定した人工データと同一の抽出条件で行う。

## 3. 承認後の変更候補

- [research-export.ts](../../backend/src/research-export.ts) と [index.ts](../../backend/src/index.ts) の個別生JSON入口。既存SELECTの固定カタログ投影を広げ、個別ダウンロードでのみ新項目を載せる。
- [experiment-research.ts](../../backend/src/experiment-research.ts) の実施JSONと研究用Excel入口。既存の実施行SELECTの投影を広げる。 `research` と `research.json` は同じ契約にする。
- [research-workbook.ts](../../backend/src/research-workbook.ts) のOverview生成、必要に応じ [integration-display-settings.ts](../../backend/src/integration-display-settings.ts) の型と値検査の共用。既存の分析JSON、CSV、閲覧用Excelに追加値や新しい失敗条件を伝播させないよう出力経路を明示する。
- 既存の `verify-experiment-research.ts`、`experiment-research-checks.ts`、`research-workbook-api-checks.ts`、`verify-research-workbook.ts` を再利用し、区分条件は `verify-experiment-learner.ts`／リハーサルワークブック回帰も使用する。更新文書は `research-workbook-11-sheets.md` と `research-event-export.md` の研究JSON／Excel節。

## 4. JSON

| 方式 | 分析と互換性 |
| --- | --- |
| 実施メタデータ | 実施単位で一対一。0参加者でも識別でき、データ量は実施あたり2値。 |
| 参加者メタデータ | 個別出力に同梱すると1ファイルで使える。実施単位で全Sessionに重ねると同一値がN組になる。 |
| イベント付与 | イベント数だけ反復し、イベントの意味や外部列契約、容量に波及する。 |
| 推奨 | 個別ダウンロードの `experiment` と実施出力の `run` に追加。実施JSONの `sessions[].experiment.runId` で割当を引く。ネストしたSession、分析API、イベント本文は既存形状を採る。 |

表示用ラベルや仮称による群番号は追加しない。 `experiment_run_catalog.run_id` は主キー、`experiment_run_sessions.session_id` は主キー。既存の結合・所属条件と読み取りトランザクションを再利用し、行数を変えるJOINや参加者別の追加SQLを設けない。UIの既定値、教材の現在値、ブラウザーの表示状態から補完しない。

個別ダウンロードの抜粋（人工例）。

```json
{
  "exportVersion": 4,
  "session": {"id": "00000000-0000-4000-8000-000000000021", "participantCode": "P-TEST-021"},
  "experiment": {
    "runId": "00000000-0000-4000-8000-000000000001",
    "integrationKitDisplayMode": "kb_and_kit",
    "integrationNodeColorMode": "by_origin"
  }
}
```

実施単位・設定導入前の例。

```json
{
  "outputContract": "sbkb-integration-research-v1",
  "run": {
    "id": "00000000-0000-4000-8000-000000000006",
    "integrationKitDisplayMode": null,
    "integrationNodeColorMode": null
  },
  "sessions": []
}
```

## 5. Excel

| 方式 | 分析の使いやすさ | 既存マクロ・サイズ・時間 |
| --- | --- | --- |
| A　Overviewに追記 | 1実施につき1組。既存 `runId` とSession IDで他シートへ結合。0件も表せる。 | 11シート、既存の順序・列・セル番地を保持。2行分。正確な行範囲を決め打ちした読取だけは確認が要る。 |
| B　Overviewと参加者単位の表 | 参加者データだけで割当を参照可能。現行分析表は主にイベント粒度で、参加者1行の専用表はない。 | 対象表と結合を追加する必要があり、末尾列でも固定ヘッダーの読取に影響。同一値を複製する。 |
| C　各シートの末尾列 | どの表からも参照しやすい。 | 固定列・幅を複数シートで改訂。イベント数に比例してXMLと処理時間が増える。 |
| D　専用シート | データモデルを独立して読める。 | 12シート化し、シート数や列挙順を前提とした分析からの影響が大きい。 |

**方式A**。Overviewの末尾に固定順で2行を追加する。列は `key,value`、キーはJSONと同じ英語、値は機械判読用コードを既存の文字列セルで出力する。「統合マップ_キット表示方式」「統合マップ_ノード色分け方式」は説明文に用い、集計キーには英語名を使う。日本語をセルにすると読みやすい一方、名称の揺れと再翻訳が必要になる。

| key | value |
| --- | --- |
| integrationKitDisplayMode | kb_and_kit |
| integrationNodeColorMode | by_origin |

## 6. CSV

個別・実施の既存CSVとイベント用CSVの列数、列名、列順を維持する。実施IDがある表は実施JSONに、`session_id` だけの表は実施JSON内の対応表または個別に取得した研究JSONにIDで結合する。同じ仮名でもSession IDで区別する。複数実施のイベントZIPから、仮名または教材だけで実施条件を割り当てない。

## 7. NULLと欠落

| 保存・出力状態 | JSON | Excel |
| --- | --- | --- |
| 有効な4組 | `kb_and_kit` / `kit_only` × `by_origin` / `uniform` | 対応するコード |
| 実在するカタログ行の両側SQL NULL | 2キーを明示し両方 `null` | 2行の値を両方 `legacy_unset` とする。Excel専用の欠測区分で、DB設定値ではない。 |
| 19E導入前に作成したファイル | キーなし | 行なし。出力による確認が未実施として扱う。 |
| カタログ行がない、片側NULL・欠落、未知コード | 対象の新項目付き出力を不整合として拒否 | 同左。明示値や `legacy_unset` に置換しない。 |

19AのDBは両項目をnullable textとして固定し、値ごとのCHECKと両側NULL一致を持つ。読み出しでも組を検査する。特に実施出力の既存 `LEFT JOIN` では、カタログ未登録と実在行の両NULLを識別するため、カタログ主キーの存在を内部で確認する。内部の目印は出力しない。新規対象のJSON・Excelでは既存の不整合系409を使用する提案。カタログのない0人実施が現在200なら、該当する出力が409になることも承認対象。旧3プロトコルは従来どおり `experiment` なし。

## 8. 旧データとの互換性

旧の統合実施の組が両側NULLのままでも出力できる。 `timed`／`manual_only` と表示設定は独立。保存条件とKBスキップ実績も独立。旧ファイルは再生成しなくても構造を読める。欠落キーから当時の既定値や公開版を推定しない。

## 9. 既存分析プログラムへの影響

JSONの既知キーだけを読む処理、Excelを `Overview.key` で読む処理は既存位置のまま利用できる。追加キーを拒否するJSON Schema、厳密なキー集合、固定のOverview行数を検査する処理は要照合。リポジトリ内の提出マップ比較は契約名・実施ID・区分を検査し、キー集合を固定していない。外部R・Python・Excelマクロは未確認。承認前に外部利用側へ仕様を提示し、必要なら配信前に互換経路か版改訂を決める。

## 10. スキーマバージョン

既存読取側が追加を受理する前提で、`exportVersion: 4` と `sbkb-integration-research-v1` を維持する案。旧ファイルと新ファイルはJSONのキーとOverviewの行の有無で識別する。イベント側の `export_schema_version=3` とイベント本体の `schema_version` は別契約として扱う。外部に厳密な契約クライアントがある場合、既存ルートの意味を維持できる版付き出力や明示選択を別途承認する。

## 11. リハーサル

実施・Sessionを明示した現在の対象範囲で、通常・リハーサルの保存値を同じ規則で出力する。取り消しと通常に残る旧スキップは従来どおり除外。既定の研究集計、イベントZIPの抽出条件、閲覧用Excelの内容・ファイル名に新規の対象を追加しない。外部分析でも `runKind` または同じ実施IDの区分を保って集計する。

## 12. 性能

追加は既存SELECTへの2列と内部の存在確認用投影、JSONは対象の実施メタデータ1組、Excelは2行。N+1、イベントごとの反復、再照会を増やさない。既存の機密情報マスキングとXLSX文字列セル生成を維持する。20,000イベント、展開XML合計128MiB、セル32,767字などの上限は維持。近傍では追加行の分だけ上限到達が早まる可能性があるため、413の挙動を確認する。

## 13. 承認後の人工データ検証

1. 実施とSessionの人工データは4組＋両NULLを通常・リハーサルに用意。同一教材の別実施、同名仮名の別Session、後日追加、0人、取消、リハーサルKBスキップ、通常に残る旧スキップを含める。保存だけを試す準備中と、進行中・終了のデータを分ける。19Aの開始制限は製品経路で検証し、進行状態の比較は既存19Aの分離DB fixtureを使用する。旧timedとmanual_only、旧STAGE1_4/5/6、対象外R05も比較する。
2. 原子的な読み取りと外部境界。各ファイルの実施ID・Session ID・仮名・固定教材を照合し、別実施や別セッション、不正なrunId、401/403、退会除外、指定なしと明示指定の差を確認。片側欠落と未知値はDB制約の人工テスト、読出し時の不整合は型境界・行fixtureで検証する。旧実施NULLとカタログ欠落を区別する。
3. 前後を同一fixtureで比較。対象キーとOverview末尾2行、抽出時刻と今回発生した出力監査などの差を明示して比較から切り分ける。件数、順序、列・既存セル、ID、マップ座標・方向・由来、提出結果、イベント、操作ログ、アンケート、時刻を確認する。CSVのBOM・CRLF・固定列、閲覧用Excel3シートは既存契約と一致。イベントmanifest・ZIPで既存件数とスキーマ版を確認する。
4. 研究用Excelを解凍・パースして11シート順、Overviewの追加行と旧セル、幅・形式・空欄、日本語、式として解釈しない文字列セルを確認。先頭からの固定行読取とキー参照の両方を検査する。
5. 小・中・大に固定のSession数・イベント数を決め、同一fixtureの前後で、所要時間、HTTP応答とファイルサイズ、ピークメモリ、SQL数を記録する。上限近傍と超過の413、途中ファイルを成功として返さないことも確認する。
6. 試行別の一意な出力先と `verifyMockTestUrl` で識別できる人工DBを使う。既存検証の `RESEARCH_CHECK_REPORT_PREFIX` は `docs/` 配下に出すため、独立検証コピーで試行別に制御して成果物を隔離する。画像・一時ZIP・ログも試行別に保存する。DB・ポート・コンテナ・ボリュームは作成時と削除時に照合する。

## 14. 復旧と承認項目

障害時は出力の投影とOverview追加だけを持たない19A互換版へ戻すか、該当の出力処理だけ前方修正する。設定列、移行、保存済み条件、研究記録、旧成果物は保持する。戻した版のファイルでは設定が確認できないため、利用者には版と出力時刻を案内し、修正後に別名で再出力する。既存ファイルを上書きしない。配信前にDBとAPIが19A列の読取に対応していることを確認する。

承認範囲は、個別JSON `experiment` と実施JSON `run` の2項目、研究ExcelのOverview末尾2行、Excelの `legacy_unset`、不整合時の409（カタログのない0人実施を含む）、現行版番号維持の可否、および上記の人工DB検証。19Aの開始制限、19C・19Dの実装、研究開始はこの承認に含めない。


## 15. 承認内容の反映と実装結果

- 方式Aを採用。個別の研究JSONと実施の研究JSONの対象メタデータ、研究ExcelのOverview末尾2行に限定して実施の割当を記録する。開始制限は19Aの条件を継続する。
- 実施出力では同じ読み取りトランザクションでカタログ行と固定教材の対応を検証する。対象出力の不整合は409にする。実在する両NULLはJSONのnull、Excelの `legacy_unset` として出力する。旧単独Sessionは従来の版と形式で出力する。
- 個別の内部データ生成は研究分析APIなどからも呼ばれるため、設定取得を対象の個別出力のみが明示的に指定する。実施出力は `run` と既存の `experiment.runId` で結合できる。研究ExcelはA19/B19とA20/B20に文字列を追記する。
- 通常・リハーサルそれぞれで4組と両NULLを実APIで検証した。同一教材の別実施、同名参加者、後から登録した参加者、妥当な0人実施、0人で必要なカタログが欠落した実施を確認した。生データの制約で作れない片側NULL、未知値、誤った固定教材への参照は、DB制約を保ったままルート・行フィクスチャで評価した。接続失敗は既存の503だった。
- 同一人工DBを19Aと19Eの両APIで読み、個別・実施JSON、Excelの11シート、CSV、閲覧用操作ログExcel、個別分析の既存内容を照合した。既存の実API回帰では、旧timed、manual_only、所属不一致、提出の由来・再送、研究Excelを確認した。旧STAGE1_4の生JSONとイベントの出力も既存回帰で成功した。
- 参加者2、16、48人の準備中実施で、JSONとExcelをウォームアップ後に各3回測定した。出力リクエストのDB問い合わせ数は全条件で19Aと同じだった。所要時間、バイト数、応答時のRSSは別保存の計測CSVを参照。実験完走後の大量イベント条件や上限近傍の新旧比較は未実施。
- リポジトリ内の読取側は既知のキーやシートを参照しており、契約 `exportVersion: 4` と `sbkb-integration-research-v1` を維持した。外部の厳密スキーマと固定行数を前提とする分析処理は未確認。
- 人工DB、専用コンテナ、専用ボリュームの片付けを確認した。19Fでは19Aの合流基準と差分のハッシュ、出力3経路、通常・リハーサルの組、旧NULL、欠落カタログ、開始制限の維持を照合する。
