# 研究者の認証と管理（項目67）

## 配布と既存環境
既存の研究者コードの所持者は主管理者（OWNER）となる。配布先を点検し、既存コードをチームに配らない。発行者ID、管理用パスキー、復旧世代、単独管理モードの設定は継続する。研究者IDと資格世代は管理用パスキーの識別子・世代とは独立している。学習者のコードと操作記録は既存の扱いを維持する。

従来の64移行を保持し、65番目の `1791385900000_add_researcher_accounts.js` を移行用ロールで実施する。事前に退避と隔離復元を確認。スキーマ作成のための一時権限は移行後に回収する。既存の通常APIロールに対する追加権限の例を示す。実際のロール名に置換し、既存の権限を事前確認する。削除認証や復旧担当とは分離する。

```sql
GRANT USAGE ON SCHEMA researcher_access TO app_login;
GRANT SELECT ON researcher_access.accounts, researcher_access.invitations, researcher_access.audit TO app_login;
GRANT INSERT(role,display_name), UPDATE(status,credential_hash,credential_generation,last_used_at)
  ON researcher_access.accounts TO app_login;
GRANT INSERT(researcher_id,generation,code_hash,expires_at), UPDATE(consumed_at,revoked_at)
  ON researcher_access.invitations TO app_login;
GRANT INSERT(actor_id,target_id,action,resource,method) ON researcher_access.audit TO app_login;
```

既存APIに必要な参加者資格の照合権限も必要。通常APIは認証スキーマの所有者にしない。DBの行を直接操作できる人がロールを越えてAPIになりすませないように運用資格を分離する。新旧APIの混在を避けてから画面を配布し、旧画面を再読み込みする。主管理者のログインだけで移行の成功を判断せず、監査・登録・停止まで人工データで確認する。管理監査か共同研究者が存在する場合は down を拒否する。利用後に切り戻す場合は受付を止め、DBと監査を保全したまま前版のWebとAPIを揃える。再導入時は招待・旧資格と監査期間を照合する。

## Web・Windowsの契約
正式HTTPSの固定オリジン、JSON、リダイレクト拒否。通常の研究者要求は既存Bearer認証を使う。GET /api/me は role=researcher に researcherRole、researcherId、displayName、credentialGeneration を追加。共同研究者（RESEARCHER）は教材・実施・出力を共用できる。参加者本人の学習操作代行、研究者管理、削除資格取得、管理用パスキー、実施・ゴールマップ・R05の完全削除は禁止。復旧は別の管理経路を使う。

管理経路の基点は `/api/research/researchers`。主管理者のみに許可する。

|操作|方法と相対経路|入力|成功|
|---|---|---|---|
|一覧|GET /|なし|200 researchers|
|追加|POST /|displayName|201 researcher|
|登録・再発行|POST /:id/invitations|replaceCredential 真偽値|201 invitationId, invitationCode, expiresAt|
|取消|DELETE /:id/invitations/:invitationId|なし|204|
|停止・再開|PATCH /:id/status|status は SUSPENDED または ACTIVE|200 researcher|
|履歴|GET /audit|任意クエリ before に nextBefore|200 entries, nextBefore|

一覧に id, displayName, role, createdAt, lastUsedAt, status, credentialGeneration, hasCredential と pendingInvitation（invitationId, expiresAt または null）を含む。最終利用の更新間隔は約1分。履歴は管理操作の確定分だけを新しい順に最大100件ずつ返す。一般の研究者要求は受付監査で、業務の成功や学習イベントを示さない。

表示名はNFKC正規化と前後の空白除去後1〜80文字。制御文字・資格情報は禁止。同名は409 display_name_conflict。画面からの発行・状態変更は X-Researcher-State に「資格世代:保留中の招待ID」を指定し、招待なしならIDを - とする。ロック後に照合し、不一致は409 researcher_state_conflict。旧連携との互換のため省略可能。送信結果不明時や競合時は一覧と管理履歴を再確認し、自動再送しない。ゴールマップの名前・位置変更も画面から expectedGoalValue に元の文字列または元の座標の配列を渡す。競合は409 goal_edit_conflict。旧版の省略要求にはこの保護がない。

登録アプリだけが `POST /api/researcher-enrollment` に invitationCode のみを送信する。Bearerは不要。初回登録コードは i67_、個別アクセスコードは r67_ に、それぞれ32バイト乱数のbase64url表現43文字を続ける。登録は発行後30分間、1回限り。成功201で researcherId、accessCode、credentialGeneration を一度だけ返す。未使用の古い招待は新規発行で失効する。再発行は replaceCredential=true で旧資格を直ちに無効化する。停止後に再開しても新規登録が必要。

応答は保存禁止。400は入力不正、401は未認証または失効、403は権限外、404 invitation_unavailable は登録不可（期限・使用済み・取消等）、409は競合、503は保管・照合失敗。登録の応答喪失や端末保存失敗は主管理者が本人確認して再発行する。コードをURL、ログ、チケット、公開画面、計測に含めない。

停止後の次の要求、分割取得と大きな出力の配信許可時点で資格を照合する。受付済みの通常操作は完了し得る。配信開始済み・端末保存済みの資料は回収できない。有効な研究者は既存のスコープ内で同じ一時ZIPを取得できる。分割取得の進捗は共同研究者と世代ごとに分ける。

## 専用回帰
人工DBガード下の db:mock researcher-access で新規構築と移行を別ターゲットで検査する。後者のみ RESEARCHER_ACCESS_TEST_MODE=upgrade。frontend で node --import tsx scripts/verify-researcher-management.mts を実行する。正式CIは既存の削除回帰ジョブの末尾に追加し、DBごとに専用の片付け処理を実行する。
