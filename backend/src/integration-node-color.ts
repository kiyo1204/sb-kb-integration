// One row per reached concept. UNION deduplicates shared ancestry and terminates
// even if a provenance cycle exists. The CTE is used only after route authorization.
export const kbKitOriginCte = `
WITH RECURSIVE color_scope AS (
  SELECT m.id, m.kit_definition_id, kit.goal_map_id
  FROM maps m
  JOIN session_stages stage ON stage.id = m.session_stage_id
  JOIN sessions session ON session.id = stage.session_id
  JOIN experiment_run_sessions member ON member.session_id = session.id
  JOIN experiment_run_catalog catalog ON catalog.run_id = member.run_id
  JOIN experiment_runs run ON run.id = member.run_id
  JOIN experiment_material_versions material ON material.id = run.material_version_id
  JOIN kit_definitions kit ON kit.id = material.kit_id AND kit.id = m.kit_definition_id
  WHERE m.id = $1::uuid AND m.type = 'INTEGRATION'
    AND session.protocol_key = 'SBKB_INTEGRATION_V1'
    AND catalog.integration_node_color_mode = 'by_origin'
    AND $2::boolean
), kb_origin(id) AS (
  SELECT imported.id
  FROM color_scope scope
  JOIN kit_concept_items item ON item.kit_definition_id = scope.kit_definition_id
  JOIN concepts goal ON goal.id = item.source_concept_id AND goal.map_id = scope.goal_map_id
  JOIN concept_provenance p ON p.source_concept_id = goal.id AND p.relation_type = 'IMPORTED_FROM'
  JOIN concepts imported ON imported.id = p.target_concept_id AND imported.map_id = scope.id
  UNION
  SELECT merged.id
  FROM kb_origin origin
  JOIN concept_provenance p ON p.source_concept_id = origin.id AND p.relation_type = 'MERGED_FROM'
  JOIN concepts merged ON merged.id = p.target_concept_id AND merged.map_id = $1::uuid
)
`;
