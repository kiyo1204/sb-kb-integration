import { useContext } from "react";
import { ResearcherManagementAccess } from "./researcher-role";
import "./research-daily.css";

const destinations = [
  ["ホーム", "/"],
  ["教材管理", "/research/materials"],
  ["ゴールマップ", "/research/goal-maps"],
  ["実施一覧", "/research/experiment-runs"],
  ["研究者管理", "/research/researchers"],
] as const;

export function ResearchNavigation({ current }: { current: (typeof destinations)[number][0] }) {
  const canManageResearchers = useContext(ResearcherManagementAccess);
  return (
    <nav className="daily-navigation" aria-label="研究者メニュー">
      <div><strong>SB / KB</strong>統合マップ研究システム</div>
      {destinations.map(([label, href]) =>
        (label !== "研究者管理" || canManageResearchers) && (
          <a key={href} href={href} aria-current={current === label ? "location" : undefined}>
            {label}
          </a>
        ),
      )}
    </nav>
  );
}
