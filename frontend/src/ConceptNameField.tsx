import { useState, type ComponentProps } from "react";

type NamedConcept = { id: string; label: string };

export default function ConceptNameField({
  id, value, concepts, editedConcept, ...inputProps
}: Pick<ComponentProps<"input">, "autoFocus" | "disabled" | "onChange"> & {
  id: string;
  value: string;
  concepts?: readonly NamedConcept[];
  editedConcept?: NamedConcept;
}) {
  const [composing, setComposing] = useState(false);
  const name = value.trim();
  const duplicate = !composing && name !== "" && name !== editedConcept?.label.trim() &&
    concepts?.some((concept) => concept.id !== editedConcept?.id && concept.label.trim() === name);
  const warningId = `${id}-duplicate-warning`;

  return (
    <>
      <input
        {...inputProps}
        id={id}
        type="text"
        autoComplete="off"
        value={value}
        required
        aria-describedby={duplicate ? warningId : undefined}
        onCompositionStart={() => setComposing(true)}
        onCompositionEnd={() => setComposing(false)}
        onBlur={() => setComposing(false)}
      />
      {concepts && (
        <p id={warningId} className="map-editor-duplicate-name" role="status">
          {duplicate ? "同じ名前の概念がすでにあります。" : null}
        </p>
      )}
    </>
  );
}
