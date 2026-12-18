# 項目19A 統合マップの実験条件

## 目的と作業状態

研究者が実施作成時に、統合マップの資料表示とKB由来ノードの色分けを独立して固定する。19Aは保存、入力検証、配布、研究者による確認を担当する。19Cは資料表示、19Dはノード描画を担当する。本書は承認済みの19A実装と、後続の19C・19Dに渡す契約を記録する。

- 調査用ブランチは codex/integration-display-settings。基準は項目16の c15903a745f775221cf2dafd25395ba1304008f5、ツリーは 1ae07098aa528172b1af20dbe922c001e242d333。
- GitHub main は 9ec45ba36a2605c941b1627bf7a096eaa9e77f4a。候補とは b94083657d18d23cddcfbcc67e51a64d7b8231fe から分岐し、候補の68ファイル、+4,508/-497行はmainの履歴に入っていない。main側の差分は #179 の HomePage.tsx の文言。候補側の差分とファイルは重複しない。
- 項目16の [CI 49826565047](https://github.com/kiyo1204/sb-kb-integration/actions/runs/49826565047) は全4ジョブ成功。3回帰ジョブのcheckoutログで同じ完全SHAを確認した。項目19Aの検証結果としては扱わない。
- 実装の開始時に、正式統合されたmainと候補のツリーを再照合し、正式統合後のmainを公開時の基準とする。READMEとBの作業は対象外。

## 現行実装

| 経路 | 確認した動作 |
| --- | --- |
| 実施作成 | ExperimentRunsPage.tsx の CreateRun が完成教材版、実施区分、人数、実施名を送信する。送信内容ごとに要求キーを保持する。experiment-run-routes.ts は Idempotency-Key を createManagedRun に渡す。 |
| 設定固定 | experiment-run-management.ts が実施と experiment_run_catalog を同一トランザクションで作成。run_kind、integration_deadline_mode、kb_link_feedback_mode が先例。新規の通常・リハーサルはいずれも manual_only。カタログ行はUPDATE不可。未使用実施の削除は別の認可済み経路が扱う。 |
| 再送 | 同一キーをアドバイザリーロックで直列化し、カタログの要求ハッシュを比較する。正常な再送には既存実施を返し、異なる内容は409。完全削除後の要求キーの再利用防止も関連する。 |
| 実施詳細 | 研究者の実施詳細と参加者取得が getManagedRun の投影を利用する。参加者画面は GET /api/research/experiment-runs/:runId/participants の run を表示する。 |
| 学習者 | sessions.ts の getSession がステージと設定を取得し、GET /api/sessions/:sessionId/flow が進行、期限、KBスキップを返す。MapPage.tsx は認証済みのセッション・マップ・ステージの一致を確認してから表示する。 |
| 参照とスキップ | 統合候補の現行プロトコルはKB参照とキットを切替可能。旧プロトコルはSB参照も維持する。進行APIの kitBuildSkipped と参照APIの状態が別にあり、スキップ済みの下書きは参照用の提出済みKBにならない。 |
| 練習 | IntegrationPractice.tsx は端末上の練習進捗からKBスナップショットを組み立てる。本編の実施設定や参照用通信に依存しない。 |
| 由来 | キット取り込みは concept_provenance に IMPORTED_FROM、マージは MERGED_FROM を保存する。再マージでは複数段の由来が残る。稼働中のマップAPIが返す isMergeResult は由来の種類を示さない。候補の通常ノード描画には本件のKB由来色分けがない。 |
| 研究出力 | 個別研究JSONは research-export.ts、実施単位JSONとCSVは experiment-research.ts、Excelは research-workbook.ts を起点とする。既存の研究対象選択、リハーサル除外、取り消し除外を維持する。 |

## 保存とマイグレーション

既存の experiment_run_catalog に nullable な text の integration_kit_display_mode と integration_node_color_mode を追加する。値は前者が kb_and_kit または kit_only、後者が by_origin または uniform。列ごとの CHECK と、両方NULLまたは両方非NULLとなる CHECK を追加する。DBの既定値はNULL。既存行のUPDATEや推測による埋め戻しは行わない。

NULLの組は当時の表示を使う既存・旧形式実施を表す。明示的な kb_and_kit + uniform と識別する。旧プロトコルは独自の表示分岐を通す。実施行を正とし、教材、参加者、マップへの値のコピーは行わない。参加者が後日登録・再認証した場合も所属実施から解決する。作成後は変更不可とし、条件が異なる実験には別の実施を作成する。

マイグレーション名は 1791370000000_add_integration_display_settings.js。正式統合後のmainで採番と権限を再確認する。変更はトランザクション内で実施し、既存のUPDATE禁止、削除ガード、認可を利用する。アプリロールと完全削除専用ロールの既存権限で必要なSELECT／INSERT／DELETEができるかを人工DBで確認し、権限の拡大は別途根拠を示す。

## APIと冪等性

- POST /api/research/experiment-runs に integrationKitDisplayMode と integrationNodeColorMode を追加する。両方省略は旧リクエストとして許容する。片方だけ、明示NULL、未知の値、大小文字違い、未知のキーは 400 run_invalid_request。実施の基本項目と既存の権限検査は維持する。
- 旧形式の要求ハッシュは完全に維持する。両項目が有効な要求のみに、固定順で両フィールドをハッシュ計算に含める。明示既定値の要求と両方省略した要求も区別する。同一キー・同一内容は同じ実施、片方でも変更した同一キーは 409 run_request_conflict。入力の検証、既存ロック、ハッシュ照合、新規作成の順を維持する。削除済みキーは再利用させない。
- 研究者の作成レスポンス、実施取得、参加者取得の run に同じ2フィールドを追加する。共通SELECTに含めるため一覧にも同じ値が届くが、一覧への表示は増やさない。旧形式は両方 null。実施詳細の参加者取得では integrationDisplayStartBlocked も返し、準備中の対象実施の開始操作を無効にする。開始APIは既存の行ロックを保ち、明示設定がある準備中の実施を 409 run_integration_display_pending で拒否する。
- 学習者は既存の GET /api/sessions/:sessionId/flow の session から取得する。getSession の同一SQLスナップショット内で、session_id を一意キーとする experiment_run_sessions からカタログに結合する。同一セッションの既存認可を使用し、クライアントから runId を受け取る経路は設けない。R05、旧プロトコル、カタログなし、旧形式は null。ログイン、コード再発行、KBスキップの認可条件には使わない。
- 研究者用の作成候補取得 GET /api/research/experiment-runs/material-versions に integrationDisplaySettingsAvailable を追加し、UIは true の場合だけ選択を提供する。無効時も旧形式の実施を作成できる。詳細では保存済みの条件と準備状態を区別して示す。

## 段階的な有効化と復旧

1. 19Aの明示設定の新規書き込みは、既定無効の STAGE1_INTEGRATION_DISPLAY_SETTINGS_WRITES で制御する。未設定と0は無効。1は承認済みの人工DBで作成・取得の4条件を検証するために使う。無効時の新規明示要求は理由付き503で入力を保持する。同一キーで確定済みの再送は新規書き込み判定より先に返す。
2. 19A段階では明示設定がある実施の開始を、UIと既存の開始APIの両方でブロックする。作成時の説明と詳細に「設定は保存できます。統合マップへの反映は準備中です」と表示する。サーバーの描画対応判定は両方の後続機能を揃えるまで無効とし、書き込みスイッチで開始条件を回避できない設計とする。正式な4条件が揃った段階で開始の解放を別途承認する。
3. 人工DBで旧データを含めて前方移行し、移行後DB＋旧API、移行後DB＋新APIの無効状態を確認する。旧APIは列省略で既存表示を保てるが、明示設定を認識できない。新しい実施を使う前に全API・フロントエンドを対応版に揃える。
4. 反映後の異常時は明示設定の新規書き込みを停止し、保存済み条件の読み取りと対応描画を維持する。明示条件が残るDBに旧APIや旧フロントエンドを混在させない。互換版への切替が必要なら対象実施の開始・継続を研究責任者と調整する。
5. 原則は列を保持した前方修正。down を設ける場合はロック下で明示設定が一件でもあれば中断する。列の削除が必要な場合は、明示設定がなく、バックアップと復元の確認が済んだ環境だけで別途承認を得る。

## 型と画面

バックエンドとフロントエンドにそれぞれ IntegrationKitDisplayMode、IntegrationNodeColorMode、IntegrationDisplaySettings を定義する。設定全体は「両方が有効値」または「両方 null」の組として扱う。旧APIや既存fixtureから両フィールドが欠けた場合だけ旧契約として扱う。新APIでの片側欠落や未知値はプロトコル異常とし、条件を適用する画面で勝手に既定値に置き換えない。

実施作成の「統合マップの設定」に2組の fieldset と legend を追加する。「KBマップとキットを切り替え」「キットのみ」、「KB由来のノードを色分けする」「すべて同じ色で表示する」。新画面の初期選択は kb_and_kit + uniform とし、候補版と同じ表示を既定にする。マージ後も由来が残る場合は色分け対象であることを補足する。キーボード、狭幅、二重送信防止、送信失敗時の選択保持、条件のみ変更した際の離脱警告を検証する。詳細は編集なし。旧形式には「従来の表示（実施作成時の設定なし）」と表示する。

| 説明用の仮称 | integrationKitDisplayMode | integrationNodeColorMode |
| --- | --- | --- |
| A | kb_and_kit | by_origin |
| B | kb_and_kit | uniform |
| C | kit_only | by_origin |
| D | kit_only | uniform |

仮称はDB、UI、研究分析の群識別子として使わない。通常・リハーサルの両方が同じ組み合わせを利用できる。N・R1・R2の進行・KBスキップの可否、旧timedの自動提出と manual_only の手動提出は既存仕様を維持する。

## 後続担当への契約

- **19Aの編集箇所**は MapPage.tsx の SessionFlowResponse、初回ロードとマップ・セッション照合、MapEditorShellへの引数の受け渡しに限定する。設定をマップの読込結果とまとめて管理し、別Map／Session遷移で共有しない。後続は渡された設定を使い、別API呼び出しやブラウザー内設定を併設しない。SessionFlowPage.tsx は共通型と案内上の必要性までに限定する。
- **19Cの編集箇所**は MapEditorShell から ConceptCanvas への資料モード引数と、ConceptCanvas の資料タブ・参照部品のマウント条件。kit_onlyではキットを初期表示し、参照ボタンと SubmittedMapReference のマウントを抑止して参照GETをゼロにする。資料枠を残してキット、取り込み、マージ、スクロール、キャンバス寸法を維持する。kb_and_kitのKBスキップ時は既存の理由表示とキット操作を維持する。旧プロトコルと現在の参照APIの認可は対象外。
- **19Dの編集箇所**は概念表示型、ConceptCanvas のノードclass付与と専用CSS。理由のない配色変更を避け、フォーカス、選択、接続、エラーの優先順位を保つ。現行マップ応答に由来の種類がないため、19Dで型とAPI投影を追加する。候補は同一マップ内の現行ノードから MERGED_FROM を再帰的に辿り、その実施固定キットと対応する IMPORTED_FROM に到達するかをサーバーで判定し、hasKbKitOrigin のような真偽値だけを返す方式。既存の由来、マージ・解除、Undo／Redo、保存のクエリを確認し、取り込み直後から再読込まで同じ判定を得られるようにする。個々の由来IDは新たに公開しない。同名や isMergeResult だけで判定しない。複数世代、他マップ混入防止、循環安全性、照会負荷を検証する。
- 本編は編集中の現行統合マップが適用対象。学習者の提出済み直接閲覧では19Dの配色を再現する案とし、提出直前との整合を確認する。研究者の提出済みマップ、履歴、参照、ゴールマップ、R05、提出画像は従来の描画を維持し、研究者には実施詳細で条件を明示する。
- 操作練習は今回の実施設定から分離する。すべての実施で同じ独立教材・手順とする。キットのみ群でも練習ではKB参照を体験できるため、研究上それを許容するかは開始前に確認する。

## 研究データと検証計画

保存するのは実施条件だけとし、マップ、由来、座標、提出、操作ログ、採点に手を加えない。19Aの研究出力は従来どおり。実研究に投入する前に、以下を別タスクで設計し、人工データで検証する。

- 実施単位JSONの run と個別JSONの experiment に表示条件を追加する。
- 研究用Excelに表示条件を追加する。既存シートの列順と意味を維持できる収録方法を決める。
- 既存JSON・Excelの利用側と互換性を確認する。CSVと閲覧用操作ログExcelの契約を維持する。
- 旧形式のnullが「作成時に本項目の設定なし」を指すことを明記する。明示された既定値と区別する。
- 既存の研究対象選択を維持し、runId、固定教材版、参加者、2条件、表示版の対応を照合する。

| 検証 | 重点 |
| --- | --- |
| DB前方移行と権限 | 旧timedとmanual_onlyを含む旧行の不変、直接INSERTの不正値・片側NULL拒否、改変拒否、最小権限、未使用実施削除とキー保護、downの拒否条件。 |
| API | 通常・リハーサルで全4組、保存・再取得・後日登録・再認証、異なる実施と別参加者への漏れなし。旧要求の既存ハッシュ再送、同時再送、片側変更、通信断後の再送、ロールバック、無効時の確定済み再送、開始ブロック。 |
| Chromium | verify-run-management-browser と verify-participant-access-browser に条件確認を追加。320／390／1366px、キーボード、送信エラーからの復帰、表示とAPI拒否の一致、従来実施の作成。 |
| 学習者と研究 | verify-experiment-learner、verify-learner-layout-browser と検証済みCIの関連回帰。N・R1・R2、KBスキップ、旧timed、進捗下書き、提出、認証、研究出力と削除。19Cの参照GETゼロと19Dの取り込み・再マージ・再読込の色は後続で検証する。 |
| 静的検査 | 変更範囲のTypeScript、ESLint、ビルド、git diff --check。項目16の70項目回帰は認可または進行に触れた後の統合検証で実行する。 |

人工DBは項目19A専用の識別子、Composeプロジェクト、ポート、ボリュームを使う。実データを使わず、検証後は作成した環境を識別して片付ける。既存テストの待機とアサーションは変更目的に沿って維持する。

## 実装箇所と残リスク

- DB・サーバー候補は新規マイグレーション、experiment-run-management.ts、experiment-run-routes.ts、sessions.ts、experiment-execution.ts、参加者詳細に開始可否を渡す experiment-participant-access.ts。型を収める専用ファイルは必要な場合に限る。
- フロント候補は ExperimentRunsPage.tsx、ExperimentParticipantsPage.tsx、MapPage.tsx、必要に応じて SessionFlowPage.tsx と設定専用型。回帰は verify-run-management.ts、verify-run-management-browser.ts、verify-participant-access-browser.ts、verify-experiment-learner.ts の既存検証を利用する。
- 最大のリスクは正式統合前の依存関係、未対応版の混在、前方移行時のテーブルロック、開始済みの実験への条件混入。公開基準の再照合、既定無効、開始ブロック、既存行の未更新、人工DBでの再送と権限検証で対処する。
- 承認済みの範囲は、2設定の固定、既定値、追加列とCHECK、API互換性、段階的有効化と人工DB検証。研究出力の変更と実験開始は別の工程で扱う。

## 19Aの検証手順

1. 新規の専用人工DBを mock-db の create で作成する。通常の開発DBと同じ接続先を使わない。専用の出力先を決める。
2. 前後端をビルド後、人工DBの接続情報と新規ディレクトリの絶対パスを INTEGRATION_DISPLAY_TEST_OUTPUT に渡し、バックエンドの test:integration-display-settings を実行する。テストは接続先を照合し、未移行の状態から旧実施を作成して前方移行を検証する。環境変数の未設定、1、0をテスト内の専用APIで切り替える。
3. ブラウザー回帰では Chromium 系ブラウザーを使用し、320・390・1366pxの実施作成、キーボード選択、保存応答なしからの同一キー再送、実施詳細と再読込を確認する。必要に応じて BROWSER_CHANNEL を指定する。
4. 学習者への配布は、専用DBのテスト内でのみ将来の開始済み状態を用意し、後日登録と同一端末での再認証を確認する。通常の実施開始APIが明示設定付き実施を拒否する検査はその前に実行する。
5. 既存回帰を組み合わせる場合は、RUN_SCREENSHOT_DIR、ACCESS_SCREENSHOT_DIR、LEARNER_SCREENSHOT_DIR、および TEMP／TMP を試行別に明示する。学習者API回帰から起動されるブラウザー回帰も親プロセスの変数を引き継ぐ。

## 19C・19Dへの引継ぎ

正式統合までは c15903a 基準から両担当が独立した作業ツリーを作り、19Aの変更対象ファイルを明示したSHA-256一覧と照合してコピーする。コピー先の既存差分を事前に確認し、衝突したファイルは自動上書きしない。DB、Viteキャッシュ、ビルド出力、ログは共有しない。正式統合後、変更対象と基準差分を再レビューし、両機能を組み合わせた4条件、本編・練習の扱い、研究出力までを再検証する。両機能が揃い研究責任者の承認を得た段階で、integrationDisplayStartBlocked と作成・詳細画面の準備中説明を一緒に更新する。
