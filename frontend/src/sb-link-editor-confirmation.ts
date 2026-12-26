export function confirmDiscardSbLinkName(saved: string, input: string): boolean {
  return saved === input || window.confirm("未保存のリンク名があります。変更を破棄しますか？");
}
