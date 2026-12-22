# 操作コマンドの利用手順

対象はSB・KB統合型学習フロー。研究者が操作を案内する場合は、Ctrl + Alt + K を押して操作コード欄を開く。入力後Enterまたは確認へ進むで確認し、Escapeまたは入力を閉じるで画面へ戻る。閉じた後は元の要素へフォーカスを戻す。編集中・保存中・IME変換中・提出確認中は既存の操作ガードに従う。

呼び出しは Ctrl + Alt + K のみ。Alt + Shift + K、画面上のメニュー、タッチ専用操作は使用しない。物理キーボードのない端末では呼び出せない。通常の学習操作には影響しない。文字入力中は入力を妨げないため呼び出さず、キーリピート、IME変換中、AltGraph、追加の修飾キーを伴う入力も受け付けない。

公開リポジトリの文書から呼び出し方法を知ることは可能。ショートカットは認証・認可の代わりにはならない。実行条件はサーバー側の既存の判定を維持する。

| 操作コード | 操作・許可 |
| --- | --- |
| switch-code | 利用コードの切替。従来の練習中・未保存編集・自動提出関連ガードが適用される |
| skip-kb | リハーサルの本編KBスキップ。従来の対象活動・保存・権限条件を適用 |
| skip-practice | 未開始のリハーサルで操作練習を一括省略。人工previewでも通常区分は不可 |

skip-practice は確認ダイアログを開き、キャンセルを初期フォーカスにする。省略成功後は開始画面に戻り、本人のセッションが開始前で許可されている間だけ開始ボタンを使用可能にする。省略自体で開始や提出をしない。練習を開く、再認証、再読み込み、別画面への移動、許可失効で省略状態は解除される。練習データを保存したまま再開する。通信・保存領域の障害時は失敗を表示し、接続状況を確認して通常練習に戻るか省略を再操作する。

## サーバーの判定
学習者本人、対象sessionId・runId、既存端末所有権、資格・実施アクセス、現行プロトコル、RUNNINGかつ未開始、catalogのrun_kind=rehearsal がすべて成立した場合だけflow.practiceSkipAllowed=true。欠落、非boolean、失敗は拒否。省略後の開始は {practiceSkipped:true} を送り、同じ条件をトランザクション内で再検査する。研究者・通常実施・旧protocol・開始済み・終了済みは拒否する。既存空bodyでの正規開始互換を維持する。元からクライアントにある正常練習完了確認をサーバーが証明する変更は今回含まない。将来、通常実施の全経路で練習完了を強制する場合にはサーバー側の完了記録・検証設計が必要。

## CI接続
専用人工DBを作成・移行し、backendのverify-practice-skip-commands.tsを実行（PRACTICE_SKIP_OUTPUT、NODE_ENV=development、STAGE1_MOCK_DATA=ONLY_SYNTHETIC、既存のmock DB検証とcleanupを利用）。preview/enabledを分けて通常拒否・リハーサル許可・APIブラウザー開始イベントを検証する。frontendのverify-practice-skip-ui-browser.tsは人工APIで実行（PRACTICE_SKIP_UI_OUTPUT、BROWSER_CHANNEL=chromium）。標準拡大検証はverify-practice-skip-zoom.tsを専用プロファイルで実行（PRACTICE_SKIP_ZOOM_OUTPUT）。既存コマンド14条件と提出結果回帰は維持。端末別の呼び出し導線の非表示・表示寸法は verify-practice-skip-input-devices.ts、練習操作途中のコマンド拒否は verify-practice-skip-guards-browser.ts で検査する。29Cで独立ジョブ practice-skip-regressions と集約チェックへの接続を実装。既存操作コード14条件のCI実行は従来の合成ブラウザー回帰に維持する。実行時は専用人工DBと一意な出力先を作成し、失敗時にも識別子を照合して片付ける。公開成果物は時間と成否のみ。

項目33Aで入力経路を変更した。操作コード回帰からキー判定の軽量テストを実行する。実ブラウザーでの確認は項目33Bで行う。
