# 67-1 個別研究者認証の先行契約

基準は main cb4d53439b0ab13c701459992557758a1fe6b841。既存の role="researcher" を維持し、GET /api/me の研究者応答に researcherId（UUID）、researcherRole（OWNER または RESEARCHER）、displayName、credentialGeneration（整数）を追加する。既存コードは固定IDのOWNERとして扱い、既存パスキーの発行者IDや世代は別のまま扱う。研究データはチーム共用。

## A担当  管理画面

すべて Bearer 認証、OWNER限定。入力は JSON。応答は no-store。招待とアクセスコードの原文は発行成功応答だけに含める。

| 操作 | API | 入力と成功応答 |
|---|---|---|
| 一覧 | GET /api/research/researchers | 200 { researchers } |
| 追加 | POST /api/research/researchers | { displayName } → 201 { researcher }。権限はRESEARCHER固定 |
| 停止・再開 | PATCH /api/research/researchers/:id/status | { status: "SUSPENDED" または "ACTIVE" } → 200 { researcher } |
| 招待・再発行 | POST /api/research/researchers/:id/invitations | { replaceCredential: boolean } → 201 { invitationId, invitationCode, expiresAt } |
| 招待取消 | DELETE /api/research/researchers/:id/invitations/:invitationId | 204 |
| 管理履歴 | GET /api/research/researchers/audit?before=… | 200 { entries, nextBefore }。カーソルをそのまま渡す |

一覧の各 researcher は id, role, displayName, status, createdAt, lastUsedAt, credentialGeneration, hasCredential。一覧では pendingInvitation として { invitationId, expiresAt } または null を返す。再読込後の取消にも invitationId を使用できる。名前は1〜80文字、改行・制御文字と資格情報を拒否。状態変更と再発行は共同研究者のみ。400 入力不正、401 未認証・資格失効、403 権限外、404 対象なし、409 状態競合、503 一時障害。OWNER用画面は researcherRole で制御する。招待原文をURLやブラウザーの永続領域に置かない。

## B担当  権限と失効

| 境界 | OWNER | RESEARCHER | 学習者 | 未認証 |
|---|---|---|---|---|
| 教材・キット・ゴールマップ作成編集、実施運用、参加者・リハーサル | 可 | 可 | 既存の本人向け学習経路のみ | 401 |
| チームの保存・履歴・研究出力、一時ZIP | 可 | 可 | 拒否 | 401 |
| 実施削除、削除資格・承認、ゴールマップ削除、管理用パスキー、研究者管理 | 既存の追加条件つき可 | 403 | 拒否 | 401 |
| 復旧CLI | 独立DB管理認証が必要 | 不可 | 不可 | 不可 |
| 招待の引換 | 有効な招待のみ | 同左 | 同左 | 同左 |

休止・再発行の確定後に旧コードを拒否。再開だけでは旧コードが復活しない。新しい招待の引換を要する。毎要求で資格を確認し、生成に時間がかかる出力は送信直前にも再確認。既に送信開始・保存したデータは回収できない。分割取得の全要求が同じ認証境界を通る。ブラウザーの進捗は共同研究者ID・資格世代ごとに分離する。一時ZIPは従来どおりチーム内の有効な研究者と既存の出力スコープで認可する。学習者の認可手順は既存どおり。

## E担当  Windows登録アプリ

POST /api/researcher-enrollment、Content-Type: application/json、入力は { invitationCode } のみ。Bearer 不要。正式HTTPSの固定接続先でリダイレクトを拒否。招待は i67_ に32バイト乱数のbase64urlを続けた47文字、有効30分、1回限り。成功201 { researcherId, accessCode, credentialGeneration }。accessCode は r67_ と32バイト乱数。本人のWindows暗号化領域で保存し、既存ログイン画面に渡す。初回アプリ内の暗号化保存はE担当。

無効、期限切れ、取消、使用済みは同じ404。並行引換は1件だけ成立する。タイムアウト時は同じ招待を再送できるが、成立済み資格の再取得はできない。応答喪失、端末変更、紛失時は本人確認後に主管理者が replaceCredential=true で旧資格を失効し、新しい招待を発行する。通信障害の記録に本文、Authorization、コードを残さない。

## D担当  移行・統合

既存64移行の後に独立した認証・管理監査スキーマを追加する。研究データのスキーマ・イベント・形式は維持。基盤→A画面→Eアプリの順。競合候補は access-control.ts、index.ts、App.tsx、出力ルートと人工DBガード。専用人工DBの個別認証回帰を独立ジョブ候補にし、既存回帰は維持する。適用前に新規DBと64件適用済みDBの両方で検証する。成果条件は権限・失効・一回限りの引換、輸出互換性、既存DBの研究行の保全。
