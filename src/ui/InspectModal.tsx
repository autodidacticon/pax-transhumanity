import React from 'react';
import { CARD_BY_ID, CardDef } from '../engine';

interface InspectModalProps {
  cardId?: number | null;
  imageSrc?: string | null;
  title?: string;
  onClose: () => void;
}

export const InspectModal: React.FC<InspectModalProps> = ({
  cardId,
  imageSrc,
  title,
  onClose,
}) => {
  if (!cardId && !imageSrc) return null;
  const def: CardDef | undefined = cardId ? CARD_BY_ID[cardId] : undefined;
  const img = def ? def.image : imageSrc!;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-content"
        style={{ maxWidth: def ? 660 : 880 }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            marginBottom: 12,
          }}
        >
          <h3 style={{ margin: 0 }}>
            {def ? `${def.code} — ${def.name}` : (title ?? 'Reference')}
          </h3>
          <button className="btn btn-sm" onClick={onClose}>
            Close
          </button>
        </div>
        <img
          src={img}
          alt={def?.name ?? title ?? 'Card'}
          style={{ width: '100%', borderRadius: 8, display: 'block' }}
        />
        {def && (
          <div style={{ marginTop: 12, display: 'flex', flexDirection: 'column', gap: 6 }}>
            {def.leftDiscipline && def.rightDiscipline && (
              <div>
                <strong>Disciplines:</strong> {def.leftDiscipline.replace('_', ' ')} (left) /{' '}
                {def.rightDiscipline.replace('_', ' ')} (right)
              </div>
            )}
            {def.surge && (
              <div>
                <strong>Surge:</strong> {def.surge.discipline.replace('_', ' ')} ({def.surge.label})
              </div>
            )}
            {(def.whiteHeat > 0 || def.blackHeat > 0) && (
              <div>
                <strong>Heat:</strong>{' '}
                {def.whiteHeat > 0 && `${def.whiteHeat} White (${def.whiteHeatLabel}) `}
                {def.blackHeat > 0 && `${def.blackHeat} Black (${def.blackHeatLabel})`}
              </div>
            )}
            {def.ability && (
              <div
                style={{
                  padding: 8,
                  borderRadius: 6,
                  background: 'rgba(56, 189, 248, 0.12)',
                  border: '1px solid rgba(56, 189, 248, 0.4)',
                }}
              >
                <strong>{def.ability.title}:</strong> {def.ability.text}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
