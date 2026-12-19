export function confirmDiscardSbLinkName(saved: string, input: string): boolean {
  return saved === input || window.confirm("未保存のリンク名があります。変更を破棄しますか？");
}

export function confirmSbLinkDeletion(saved: string, input: string): boolean {
  return window.confirm(
    `「${saved}」を削除しますか？` +
    (saved !== input ? " 未保存のリンク名も破棄されます。" : ""),
  );
}
