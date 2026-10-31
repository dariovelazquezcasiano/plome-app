import { ChangeEvent, FocusEvent, FormEvent, TouchEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { IonAlert, IonApp, IonIcon, IonSpinner } from '@ionic/react';
import { App as CapacitorApp } from '@capacitor/app';
import { Capacitor, registerPlugin } from '@capacitor/core';
import { Directory, Filesystem } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import {
  addOutline,
  arrowBackOutline,
  calculatorOutline,
  cameraOutline,
  chevronForwardOutline,
  checkmarkCircleOutline,
  closeOutline,
  createOutline,
  documentAttachOutline,
  downloadOutline,
  ellipsisVerticalOutline,
  eyeOffOutline,
  eyeOutline,
  fileTrayFullOutline,
  funnelOutline,
  imageOutline,
  reloadOutline,
  removeOutline,
  refreshOutline,
  saveOutline,
  searchOutline,
  settingsOutline,
  trashOutline,
} from 'ionicons/icons';
import {
  createFreshPlumbingDb,
  DatabaseBackupStats,
  getPlumbingDb,
  IncompatibleDatabaseError,
  PlumbingDb,
} from './db/plumbingDb';
import {
  PackageDesign,
  PackageDesignInput,
  PackageSummary,
  PieceInput,
  PipeGroup,
  PipePiece,
  PlumbingPackage,
  TabKey,
} from './types';
import {
  formatFractionInches,
  formatLengthPair,
  formatMillimeters,
  inchesToMillimeters,
  millimetersToInches,
  parseInches,
  thousandthsToInches,
} from './utils/conversions';
import { createPortableBackupArchive, readPortableBackupArchive } from './utils/portableBackup';

type ConfirmState = {
  header: string;
  message: string;
  confirmText?: string;
  destructive?: boolean;
  onConfirm: () => Promise<void> | void;
};

type PackageFormState = {
  mode: 'create' | 'edit';
  id?: number;
  name: string;
};

type GroupFormState = {
  mode: 'create' | 'edit';
  id?: number;
  packageId: number;
  pipeSize: string;
};

type PieceFormState = {
  mode: 'create' | 'edit';
  id?: number;
  groupId: number;
  name: string;
  quantity: number;
  lengthInches: string;
};

type ConversionHistoryItem = {
  id: string;
  inches: string;
  millimeters: string;
};

type TransferStatus = {
  kind: 'working' | 'success' | 'error';
  message: string;
};

type PendingImport = {
  bytes: Uint8Array;
  fileName: string;
};

type IncomingBackupPlugin = {
  readIncomingFile(): Promise<{ name: string; data: string }>;
};

const IncomingBackup = registerPlugin<IncomingBackupPlugin>('IncomingBackup');

type TouchPoint = {
  x: number;
  y: number;
};

type TouchGestureState = {
  mode: 'none' | 'pan' | 'pinch';
  startDistance: number;
  startOffset: TouchPoint;
  startPoint: TouchPoint;
  startScale: number;
};

const HISTORY_KEY = 'app-plomeria-conversion-history';
const HISTORY_LIMIT = 2;
const HISTORY_DEBOUNCE_MS = 2500;

export default function App() {
  const [activeTab, setActiveTab] = useState<TabKey>('convert');
  const [db, setDb] = useState<PlumbingDb | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [incompatibleDatabase, setIncompatibleDatabase] = useState(false);
  const [recoveryConfirmOpen, setRecoveryConfirmOpen] = useState(false);
  const [packages, setPackages] = useState<PackageSummary[]>([]);
  const [selectedPackageId, setSelectedPackageId] = useState<number | null>(null);
  const [selectedPackage, setSelectedPackage] = useState<PlumbingPackage | null>(null);
  const [confirm, setConfirm] = useState<ConfirmState | null>(null);
  const [packageForm, setPackageForm] = useState<PackageFormState | null>(null);
  const [groupForm, setGroupForm] = useState<GroupFormState | null>(null);
  const [pieceForm, setPieceForm] = useState<PieceFormState | null>(null);
  const [packageOptionsOpen, setPackageOptionsOpen] = useState(false);
  const [designSheetOpen, setDesignSheetOpen] = useState(false);
  const [designViewerOpen, setDesignViewerOpen] = useState(false);
  const [showEditControls, setShowEditControls] = useState(false);
  const [incomingBackup, setIncomingBackup] = useState<PendingImport | null>(null);
  const [incomingBackupError, setIncomingBackupError] = useState('');
  const hardwareBackActionRef = useRef<() => boolean>(() => false);

  useEffect(() => {
    if (Capacitor.getPlatform() !== 'android') return;

    let disposed = false;
    let removeListener: (() => Promise<void>) | null = null;
    let handledUrl = '';

    const openIncomingBackup = async (url: string) => {
      let scheme = '';
      try {
        scheme = new URL(url).protocol;
      } catch {
        return;
      }
      if (disposed || handledUrl === url || (scheme !== 'content:' && scheme !== 'file:')) return;
      handledUrl = url;

      try {
        const incoming = await IncomingBackup.readIncomingFile();
        if (disposed) return;
        setIncomingBackupError('');
        setIncomingBackup({ bytes: base64ToUint8Array(incoming.data), fileName: incoming.name });
        setActiveTab('settings');
      } catch (cause) {
        if (disposed) return;
        setIncomingBackup(null);
        setIncomingBackupError('No se pudo leer el respaldo recibido. Intenta tocar el archivo otra vez desde WhatsApp.');
        setActiveTab('settings');
        console.error('No se pudo abrir el respaldo recibido', cause);
      } finally {
        if (handledUrl === url) handledUrl = '';
      }
    };

    void CapacitorApp.addListener('appUrlOpen', ({ url }) => {
      void openIncomingBackup(url);
    }).then((listener) => {
      if (disposed) {
        void listener.remove();
        return;
      }
      removeListener = () => listener.remove();
    });

    void CapacitorApp.getLaunchUrl().then((launch) => {
      if (launch?.url) void openIncomingBackup(launch.url);
    });

    return () => {
      disposed = true;
      if (removeListener) void removeListener();
    };
  }, []);

  useEffect(() => {
    hardwareBackActionRef.current = () => {
      if (designViewerOpen) {
        setDesignViewerOpen(false);
        return true;
      }
      if (confirm) {
        setConfirm(null);
        return true;
      }
      if (pieceForm) {
        setPieceForm(null);
        return true;
      }
      if (groupForm) {
        setGroupForm(null);
        return true;
      }
      if (packageForm) {
        setPackageForm(null);
        return true;
      }
      if (packageOptionsOpen) {
        setPackageOptionsOpen(false);
        return true;
      }
      if (designSheetOpen) {
        setDesignSheetOpen(false);
        return true;
      }
      if (activeTab === 'packages' && selectedPackageId !== null) {
        setSelectedPackageId(null);
        return true;
      }
      return false;
    };
  }, [activeTab, confirm, designSheetOpen, designViewerOpen, groupForm, packageForm, packageOptionsOpen, pieceForm, selectedPackageId]);

  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;

    let disposed = false;
    let removeListener: (() => Promise<void>) | null = null;

    void CapacitorApp.addListener('backButton', ({ canGoBack }) => {
      if (hardwareBackActionRef.current()) return;
      if (canGoBack) {
        window.history.back();
      } else {
        void CapacitorApp.exitApp();
      }
    }).then((listener) => {
      if (disposed) {
        void listener.remove();
        return;
      }
      removeListener = () => listener.remove();
    });

    return () => {
      disposed = true;
      if (removeListener) void removeListener();
    };
  }, []);

  const loadPackages = useCallback((database: PlumbingDb) => {
    setPackages(database.listPackages());
  }, []);

  const loadSelectedPackage = useCallback((database: PlumbingDb, id: number | null) => {
    setSelectedPackage(id ? database.getPackage(id) : null);
  }, []);

  useEffect(() => {
    let mounted = true;

    getPlumbingDb()
      .then((database) => {
        if (!mounted) return;
        setDb(database);
        loadPackages(database);
        setLoading(false);
      })
      .catch((cause: unknown) => {
        if (!mounted) return;
        if (cause instanceof IncompatibleDatabaseError) {
          setIncompatibleDatabase(true);
          setRecoveryConfirmOpen(true);
          setLoading(false);
          return;
        }
        setError(cause instanceof Error ? cause.message : 'No se pudo abrir la base local');
        setLoading(false);
      });

    return () => {
      mounted = false;
    };
  }, [loadPackages]);

  useEffect(() => {
    if (!db) return;
    loadSelectedPackage(db, selectedPackageId);
  }, [db, loadSelectedPackage, selectedPackageId]);

  const askConfirm = useCallback((nextConfirm: ConfirmState) => {
    setConfirm(nextConfirm);
  }, []);

  const runMutation = useCallback(
    async (mutation: (database: PlumbingDb) => Promise<void> | void) => {
      if (!db) return;
      await mutation(db);
      loadPackages(db);
      loadSelectedPackage(db, selectedPackageId);
    },
    [db, loadPackages, loadSelectedPackage, selectedPackageId],
  );

  const createNewDatabase = async () => {
    setRecoveryConfirmOpen(false);
    setLoading(true);
    setError('');

    try {
      const database = await createFreshPlumbingDb();
      setDb(database);
      loadPackages(database);
      setSelectedPackageId(null);
      setSelectedPackage(null);
      setIncompatibleDatabase(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'No se pudo crear la nueva base local');
      setIncompatibleDatabase(false);
    } finally {
      setLoading(false);
    }
  };

  const closeSheets = () => {
    setPackageForm(null);
    setGroupForm(null);
    setPieceForm(null);
    setDesignSheetOpen(false);
    setDesignViewerOpen(false);
  };

  const savePackage = (form: PackageFormState) => {
    const cleanName = form.name.trim();
    if (!cleanName) return;

    askConfirm({
      header: form.mode === 'create' ? 'Crear paquete' : 'Guardar cambios',
      message: form.mode === 'create' ? `Se creara "${cleanName}".` : `Se actualizara "${cleanName}".`,
      confirmText: form.mode === 'create' ? 'Crear' : 'Guardar',
      onConfirm: async () => {
        let nextId = form.id ?? null;

        await runMutation(async (database) => {
          if (form.mode === 'create') {
            nextId = await database.createPackage(cleanName);
          } else if (form.id) {
            await database.updatePackage(form.id, cleanName);
          }
        });

        closeSheets();
        if (nextId) {
          setSelectedPackageId(nextId);
          setActiveTab('packages');
        }
      },
    });
  };

  const saveGroup = (form: GroupFormState) => {
    const pipeSize = form.pipeSize.trim();
    if (!pipeSize) return;

    askConfirm({
      header: form.mode === 'create' ? 'Agregar tubo' : 'Guardar tubo',
      message: `Tamano de tubo: ${pipeSize} pulg.`,
      confirmText: 'Guardar',
      onConfirm: async () => {
        await runMutation(async (database) => {
          if (form.mode === 'create') {
            await database.createGroup(form.packageId, pipeSize);
          } else if (form.id) {
            await database.updateGroup(form.id, pipeSize);
          }
        });
        closeSheets();
      },
    });
  };

  const savePiece = (form: PieceFormState) => {
    const input: PieceInput = {
      name: form.name.trim(),
      quantity: Number(form.quantity),
      lengthInches: form.lengthInches.trim(),
    };

    if (!input.name || input.quantity < 1 || parseInches(input.lengthInches) === null) return;

    askConfirm({
      header: form.mode === 'create' ? 'Agregar pieza' : 'Guardar pieza',
      message: `${input.quantity} x ${input.name} a ${input.lengthInches} pulg.`,
      confirmText: 'Guardar',
      onConfirm: async () => {
        await runMutation(async (database) => {
          if (form.mode === 'create') {
            await database.createPiece(form.groupId, input);
          } else if (form.id) {
            await database.updatePiece(form.id, input);
          }
        });
        closeSheets();
      },
    });
  };

  const activeTitle =
    activeTab === 'convert'
      ? 'Plome-APP'
      : activeTab === 'packages'
        ? selectedPackage?.name ?? 'Paquetes'
        : 'Ajustes';

  if (loading) {
    return (
      <IonApp>
        <div className="loading-screen">
          <IonSpinner name="crescent" />
          <span>Abriendo base local</span>
        </div>
      </IonApp>
    );
  }

  if (error) {
    return (
      <IonApp>
        <div className="loading-screen error-screen">
          <strong>No se pudo iniciar</strong>
          <span>{error}</span>
        </div>
      </IonApp>
    );
  }

  if (incompatibleDatabase) {
    return (
      <IonApp>
        <div className="loading-screen error-screen database-recovery">
          <strong>Base de datos no compatible</strong>
          <span>La base guardada no puede usarse con esta version de Plome-APP.</span>
          <button className="wide-action danger-outline" type="button" onClick={() => setRecoveryConfirmOpen(true)}>
            Crear nueva base
          </button>
        </div>
        <IonAlert
          isOpen={recoveryConfirmOpen}
          header="Base no compatible"
          message="Se creara una base nueva con Paquete ejemplo. Los datos antiguos se perderan."
          buttons={[
            { text: 'Cancelar', role: 'cancel' },
            {
              text: 'Crear nueva',
              role: 'destructive',
              handler: () => {
                void createNewDatabase();
              },
            },
          ]}
          onDidDismiss={() => setRecoveryConfirmOpen(false)}
        />
      </IonApp>
    );
  }

  return (
    <IonApp>
      <div className="app-frame">
        <header className="top-bar">
          <button
            className={`icon-button ${activeTab === 'packages' && selectedPackage ? '' : 'hidden'}`}
            type="button"
            title="Volver"
            onClick={() => setSelectedPackageId(null)}
          >
            <IonIcon icon={arrowBackOutline} />
          </button>
          <div>
            <h1>{activeTitle}</h1>
          </div>
        </header>

        <main className="screen">
          <div className="tab-view" hidden={activeTab !== 'convert'}>
            <ConverterScreen />
          </div>

          <div className="tab-view" hidden={activeTab !== 'packages'}>
            {!selectedPackage ? (
              <PackagesScreen
                packages={packages}
                onSelect={(id) => setSelectedPackageId(id)}
                onCreate={() => setPackageForm({ mode: 'create', name: '' })}
                onToggleDone={(item) =>
                  runMutation((database) => database.togglePackageDone(item.id, !item.done))
                }
              />
            ) : (
              <PackageDetailScreen
                item={selectedPackage}
                showEditControls={showEditControls}
                onOpenDesign={() => {
                  setDesignViewerOpen(false);
                  setDesignSheetOpen(true);
                }}
                onOpenOptions={() => setPackageOptionsOpen(true)}
                onToggleEditControls={() => setShowEditControls((current) => !current)}
                onAddGroup={() =>
                  setGroupForm({ mode: 'create', packageId: selectedPackage.id, pipeSize: '' })
                }
                onEditGroup={(group) =>
                  setGroupForm({
                    mode: 'edit',
                    id: group.id,
                    packageId: group.packageId,
                    pipeSize: group.pipeSize,
                  })
                }
                onDeleteGroup={(group) =>
                  askConfirm({
                    header: 'Eliminar tubo',
                    message: `Se borrara el grupo de ${group.pipeSize} pulg y sus piezas.`,
                    confirmText: 'Eliminar',
                    destructive: true,
                    onConfirm: () => runMutation((database) => database.deleteGroup(group.id)),
                  })
                }
                onAddPiece={(groupId) =>
                  setPieceForm({ mode: 'create', groupId, name: '', quantity: 1, lengthInches: '' })
                }
                onEditPiece={(piece) =>
                  setPieceForm({
                    mode: 'edit',
                    id: piece.id,
                    groupId: piece.groupId,
                    name: piece.name,
                    quantity: piece.quantity,
                    lengthInches: piece.lengthInches,
                  })
                }
                onDeletePiece={(piece) =>
                  askConfirm({
                    header: 'Eliminar pieza',
                    message: `Se borrara "${piece.name}".`,
                    confirmText: 'Eliminar',
                    destructive: true,
                    onConfirm: () => runMutation((database) => database.deletePiece(piece.id)),
                  })
                }
                onTogglePieceCut={(piece) =>
                  runMutation((database) => database.togglePieceCut(piece.id, !piece.cutDone))
                }
                onToggleAllPieces={() => {
                  const pieces = selectedPackage.groups.flatMap((group) => group.pieces);
                  if (pieces.length === 0) return;
                  const allDone = pieces.every((piece) => piece.cutDone);
                  askConfirm({
                    header: allDone ? 'Desmarcar piezas' : 'Marcar piezas',
                    message: allDone
                      ? 'Se quitará la marca de todas las piezas de este paquete.'
                      : 'Se marcarán como hechas todas las piezas de este paquete.',
                    confirmText: allDone ? 'Desmarcar' : 'Marcar',
                    destructive: allDone,
                    onConfirm: () => runMutation((database) => database.setAllPiecesCut(selectedPackage.id, !allDone)),
                  });
                }}
              />
            )}
          </div>

          {db && (
            <div className="tab-view" hidden={activeTab !== 'settings'}>
              <SettingsScreen
                db={db}
                incomingImport={incomingBackup}
                incomingImportError={incomingBackupError}
                onIncomingImportHandled={() => setIncomingBackup(null)}
                onImport={() => {
                  loadPackages(db);
                  setSelectedPackageId(null);
                  setSelectedPackage(null);
                  setDesignSheetOpen(false);
                  setDesignViewerOpen(false);
                }}
                onResetExamples={() =>
                  askConfirm({
                    header: 'Reiniciar datos',
                    message: 'Se eliminaran los paquetes actuales. Esta accion no se puede deshacer.',
                    confirmText: 'Reiniciar',
                    destructive: true,
                    onConfirm: async () => {
                      const database = await createFreshPlumbingDb();
                      setDb(database);
                      loadPackages(database);
                      setSelectedPackageId(null);
                      setSelectedPackage(null);
                    },
                  })
                }
              />
            </div>
          )}
        </main>

        <nav className="bottom-tabs" aria-label="Navegacion principal">
          <TabButton
            active={activeTab === 'convert'}
            icon={calculatorOutline}
            label="Convertir"
            onClick={() => setActiveTab('convert')}
          />
          <TabButton
            active={activeTab === 'packages'}
            icon={fileTrayFullOutline}
            label="Paquetes"
            onClick={() => setActiveTab('packages')}
          />
          <TabButton
            active={activeTab === 'settings'}
            icon={settingsOutline}
            label="Ajustes"
            onClick={() => setActiveTab('settings')}
          />
        </nav>
      </div>

      {packageForm && <PackageSheet form={packageForm} onClose={() => setPackageForm(null)} onSave={savePackage} />}
      {groupForm && <GroupSheet form={groupForm} onClose={() => setGroupForm(null)} onSave={saveGroup} />}
      {pieceForm && <PieceSheet form={pieceForm} onClose={() => setPieceForm(null)} onSave={savePiece} />}
      {designSheetOpen && selectedPackage && (
        <DesignSheet
          item={selectedPackage}
          showEditControls={showEditControls}
          viewerOpen={designViewerOpen}
          onOpenViewer={() => setDesignViewerOpen(true)}
          onCloseViewer={() => setDesignViewerOpen(false)}
          onClose={() => {
            setDesignViewerOpen(false);
            setDesignSheetOpen(false);
          }}
          onSaveDesign={(input) => runMutation((database) => database.savePackageDesign(selectedPackage.id, input))}
          onDeleteDesign={() =>
            askConfirm({
              header: 'Quitar diseño',
              message: `Se eliminara la imagen de "${selectedPackage.name}".`,
              confirmText: 'Quitar',
              destructive: true,
              onConfirm: () => runMutation((database) => database.deletePackageDesign(selectedPackage.id)),
            })
          }
        />
      )}
      {packageOptionsOpen && selectedPackage && (
        <PackageOptionsSheet
          item={selectedPackage}
          onClose={() => setPackageOptionsOpen(false)}
          onEdit={() => {
            setPackageOptionsOpen(false);
            setPackageForm({ mode: 'edit', id: selectedPackage.id, name: selectedPackage.name });
          }}
          onDelete={() => {
            setPackageOptionsOpen(false);
            askConfirm({
              header: 'Eliminar paquete',
              message: `Se borrara "${selectedPackage.name}" con sus tubos y piezas.`,
              confirmText: 'Eliminar',
              destructive: true,
              onConfirm: async () => {
                await runMutation(async (database) => {
                  await database.deletePackage(selectedPackage.id);
                });
                setSelectedPackageId(null);
              },
            });
          }}
        />
      )}

      <IonAlert
        isOpen={confirm !== null}
        header={confirm?.header}
        message={confirm?.message}
        buttons={[
          { text: 'Cancelar', role: 'cancel' },
          {
            text: confirm?.confirmText ?? 'Confirmar',
            role: confirm?.destructive ? 'destructive' : 'confirm',
            handler: () => {
              void confirm?.onConfirm();
            },
          },
        ]}
        onDidDismiss={() => setConfirm(null)}
      />
    </IonApp>
  );
}

function ConverterScreen() {
  const [inchesText, setInchesText] = useState('2 1/2');
  const [millimetersText, setMillimetersText] = useState('63.5');
  const [thousandthsText, setThousandthsText] = useState('');
  const [thousandthsInchesText, setThousandthsInchesText] = useState('');
  const [history, setHistory] = useState<ConversionHistoryItem[]>(() => readHistory());
  const commitTimer = useRef<number | null>(null);

  const clearPendingCommit = useCallback(() => {
    if (commitTimer.current) {
      window.clearTimeout(commitTimer.current);
      commitTimer.current = null;
    }
  }, []);

  const selectInputValue = (event: FocusEvent<HTMLInputElement>) => {
    const input = event.currentTarget;
    window.setTimeout(() => input.select(), 0);
  };

  const commit = useCallback(
    (inches = inchesText, millimeters = millimetersText) => {
      const cleanInches = inches.trim();
      const cleanMillimeters = millimeters.trim();

      if (!canStoreConversion(cleanInches, cleanMillimeters)) {
        return;
      }

      const next: ConversionHistoryItem = {
        id: `${Date.now()}`,
        inches: cleanInches,
        millimeters: cleanMillimeters,
      };

      setHistory((current) => {
        const filtered = current.filter(
          (item) => item.inches !== next.inches || item.millimeters !== next.millimeters,
        );
        const updated = [next, ...filtered].slice(0, HISTORY_LIMIT);
        localStorage.setItem(HISTORY_KEY, JSON.stringify(updated));
        return updated;
      });
    },
    [inchesText, millimetersText],
  );

  const scheduleCommit = useCallback(
    (inches: string, millimeters: string) => {
      clearPendingCommit();
      commitTimer.current = window.setTimeout(() => {
        commit(inches, millimeters);
        commitTimer.current = null;
      }, HISTORY_DEBOUNCE_MS);
    },
    [clearPendingCommit, commit],
  );

  useEffect(() => clearPendingCommit, [clearPendingCommit]);

  const handleInches = (value: string) => {
    clearPendingCommit();
    setInchesText(value);
    const millimeters = inchesToMillimeters(value);
    const nextMillimeters = formatMillimeters(millimeters);
    setMillimetersText(nextMillimeters);
    if (millimeters !== null && value.trim() && nextMillimeters) scheduleCommit(value, nextMillimeters);
  };

  const handleMillimeters = (value: string) => {
    clearPendingCommit();
    setMillimetersText(value);
    const inches = millimetersToInches(value);
    const nextInches = formatFractionInches(inches);
    setInchesText(nextInches);
    if (inches !== null && value.trim() && nextInches) scheduleCommit(nextInches, value);
  };

  const handleThousandths = (value: string) => {
    setThousandthsText(value);
    setThousandthsInchesText(formatFractionInches(thousandthsToInches(value)));
  };

  return (
    <section className="stack">
      <div className="converter-card">
        <div className="section-heading">
          <IonIcon icon={calculatorOutline} />
          <h2>Pulgadas / Milimetros</h2>
        </div>

        <div className="converter-grid">
          <div className="field">
            <label htmlFor="converter-inches">Pulgadas</label>
            <input
              id="converter-inches"
              value={inchesText}
              inputMode="text"
              autoCapitalize="off"
              autoComplete="off"
              spellCheck={false}
              placeholder="2 1/2"
              onFocus={selectInputValue}
              onBlur={() => {
                clearPendingCommit();
                commit();
              }}
              onChange={(event) => handleInches(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  clearPendingCommit();
                  commit();
                }
              }}
            />
          </div>

          <div className="field converter-field-highlight">
            <label htmlFor="converter-millimeters">Milimetros</label>
            <input
              id="converter-millimeters"
              value={millimetersText}
              inputMode="decimal"
              autoComplete="off"
              placeholder="63.5"
              onFocus={selectInputValue}
              onBlur={() => {
                clearPendingCommit();
                commit();
              }}
              onChange={(event) => handleMillimeters(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  clearPendingCommit();
                  commit();
                }
              }}
            />
          </div>
        </div>

      </div>

      <div className="panel">
        <div className="section-heading compact">
          <IonIcon icon={refreshOutline} />
          <h2>Historial</h2>
        </div>
        <div className="history-list">
          {history.length === 0 && <EmptyState title="Sin historial" />}
          {history.map((item) => (
            <button
              className="history-row"
              type="button"
              key={item.id}
              onClick={() => {
                setInchesText(item.inches);
                setMillimetersText(item.millimeters);
              }}
            >
              <span>{item.inches} pulg</span>
              <strong>{item.millimeters} mm</strong>
            </button>
          ))}
        </div>
      </div>

      <div className="converter-card">
        <div className="section-heading">
          <IonIcon icon={calculatorOutline} />
          <h2>Milésimas a pulgadas</h2>
        </div>
        <div className="converter-grid">
          <div className="field">
            <label htmlFor="converter-thousandths">Milésimas</label>
            <input
              id="converter-thousandths"
              value={thousandthsText}
              inputMode="decimal"
              autoComplete="off"
              placeholder="1.500"
              onFocus={selectInputValue}
              onChange={(event) => handleThousandths(event.target.value)}
            />
          </div>
          <div className="field converter-field-highlight">
            <label htmlFor="converter-thousandths-inches">Pulgadas</label>
            <input
              id="converter-thousandths-inches"
              value={thousandthsInchesText}
              readOnly
              placeholder="1 1/2"
            />
          </div>
        </div>
      </div>
    </section>
  );
}

function PackagesScreen({
  packages,
  onSelect,
  onCreate,
  onToggleDone,
}: {
  packages: PackageSummary[];
  onSelect: (id: number) => void;
  onCreate: () => void;
  onToggleDone: (item: PackageSummary) => void;
}) {
  const [query, setQuery] = useState('');
  const filteredPackages = useMemo(() => {
    const clean = query.trim().toLowerCase();
    if (!clean) return packages;
    return packages.filter((item) => item.name.toLowerCase().includes(clean));
  }, [packages, query]);

  return (
    <section className="stack">
      <div className="toolbar-row">
        <label className="search-box">
          <IonIcon icon={searchOutline} />
          <input value={query} placeholder="Buscar paquetes" onChange={(event) => setQuery(event.target.value)} />
        </label>
        <button className="primary-button square" type="button" title="Nuevo paquete" onClick={onCreate}>
          <IonIcon icon={addOutline} />
        </button>
      </div>

      <div className="package-list">
        {filteredPackages.length === 0 && <EmptyState title="Sin paquetes" />}
        {filteredPackages.map((item) => (
          <article className={`package-card ${item.done ? 'is-done' : ''}`} key={item.id} onClick={() => onSelect(item.id)}>
            <div className="package-icon">
              <IonIcon icon={funnelOutline} />
            </div>
            <div className="package-copy">
              <h2>{item.name}</h2>
              <p>
                {item.groupCount} tubos | {item.pieceCount} piezas
              </p>
            </div>
            <button
              className="package-check-button"
              type="button"
              title={item.done ? 'Marcar pendiente' : 'Marcar hecho'}
              aria-label={item.done ? `Marcar ${item.name} como pendiente` : `Marcar ${item.name} como hecho`}
              aria-pressed={item.done}
              onClick={(event) => {
                event.stopPropagation();
                onToggleDone(item);
              }}
            >
              <IonIcon icon={checkmarkCircleOutline} />
            </button>
            <IonIcon className="package-chevron" icon={chevronForwardOutline} />
          </article>
        ))}
      </div>
    </section>
  );
}

function PackageDetailScreen({
  item,
  showEditControls,
  onOpenDesign,
  onOpenOptions,
  onToggleEditControls,
  onAddGroup,
  onEditGroup,
  onDeleteGroup,
  onAddPiece,
  onEditPiece,
  onDeletePiece,
  onTogglePieceCut,
  onToggleAllPieces,
}: {
  item: PlumbingPackage;
  showEditControls: boolean;
  onOpenDesign: () => void;
  onOpenOptions: () => void;
  onToggleEditControls: () => void;
  onAddGroup: () => void;
  onEditGroup: (group: PipeGroup) => void;
  onDeleteGroup: (group: PipeGroup) => void;
  onAddPiece: (groupId: number) => void;
  onEditPiece: (piece: PipePiece) => void;
  onDeletePiece: (piece: PipePiece) => void;
  onTogglePieceCut: (piece: PipePiece) => void;
  onToggleAllPieces: () => void;
}) {
  const allPieces = item.groups.flatMap((group) => group.pieces);
  const hasPieces = allPieces.length > 0;
  const allPiecesDone = hasPieces && allPieces.every((piece) => piece.cutDone);
  const totalPieces = item.groups.reduce(
    (total, group) => total + group.pieces.reduce((pieces, piece) => pieces + piece.quantity, 0),
    0,
  );

  return (
    <section className="stack detail-screen">
      <div className="detail-summary">
        <div>
          <h2>{item.name}</h2>
          <p>
            {item.groups.length} tubos | {totalPieces} cortes
          </p>
        </div>
        <button className="icon-button" type="button" title="Opciones del paquete" onClick={onOpenOptions}>
          <IonIcon icon={ellipsisVerticalOutline} />
        </button>
      </div>

      <div className="detail-actions">
        <button className="package-action-button tube-action" type="button" onClick={onAddGroup}>
          <IonIcon icon={addOutline} />
          Tubo
        </button>
        <button
          className={`package-action-button file-action ${item.design ? 'active' : ''}`}
          type="button"
          onClick={onOpenDesign}
        >
          <IonIcon icon={item.design ? imageOutline : documentAttachOutline} />
          Diseño
        </button>
        <button
          className={`package-action-button view-action ${showEditControls ? '' : 'active'}`}
          type="button"
          title={showEditControls ? 'Ocultar controles' : 'Mostrar controles'}
          onClick={onToggleEditControls}
        >
          <IonIcon icon={showEditControls ? eyeOffOutline : eyeOutline} />
          {showEditControls ? 'Limpio' : 'Editar'}
        </button>
        <button
          className={`package-action-button bulk-action ${allPiecesDone ? 'is-complete' : ''}`}
          type="button"
          title={allPiecesDone ? 'Desmarcar todas las piezas' : 'Marcar todas las piezas'}
          disabled={!hasPieces}
          onClick={onToggleAllPieces}
        >
          <IonIcon icon={checkmarkCircleOutline} />
          Todo
        </button>
      </div>

      {item.groups.length === 0 && <EmptyState title="Sin tubos" />}

      {item.groups.map((group) => (
        <section className="tube-section" key={group.id}>
          <div className={`tube-header ${showEditControls ? '' : 'clean-mode'}`}>
            {showEditControls && (
              <div className="row-actions">
                <button className="icon-button small" type="button" title="Agregar pieza" onClick={() => onAddPiece(group.id)}>
                  <IonIcon icon={addOutline} />
                </button>
                <button className="icon-button small" type="button" title="Editar tubo" onClick={() => onEditGroup(group)}>
                  <IonIcon icon={createOutline} />
                </button>
                <button className="icon-button small danger" type="button" title="Eliminar tubo" onClick={() => onDeleteGroup(group)}>
                  <IonIcon icon={trashOutline} />
                </button>
              </div>
            )}
            <div className="tube-title">
              <h3>Tubo: {group.pipeSize} pulg</h3>
            </div>
          </div>

          <div className="piece-list">
            {group.pieces.length === 0 && <EmptyState title="Sin piezas" />}
            {group.pieces.map((piece) => {
              const pair = formatLengthPair(piece.lengthInches);

              return (
                <article
                  className={`piece-row ${piece.cutDone ? 'is-done' : ''} ${showEditControls ? '' : 'clean-mode'}`}
                  key={piece.id}
                >
                  {showEditControls && (
                    <div className="piece-controls">
                      <button className="icon-button small" type="button" title="Editar pieza" onClick={() => onEditPiece(piece)}>
                        <IonIcon icon={createOutline} />
                      </button>
                      <button className="icon-button small danger" type="button" title="Eliminar pieza" onClick={() => onDeletePiece(piece)}>
                        <IonIcon icon={trashOutline} />
                      </button>
                    </div>
                  )}
                  <div className="piece-info">
                    <div className="piece-info-line">
                      <h4>{piece.name}</h4>
                      <strong>{piece.quantity} pzas</strong>
                    </div>
                    <div className="piece-info-line measures">
                      <span>{pair.inches} pulg</span>
                      <span>{pair.millimeters || '--'} mm</span>
                    </div>
                  </div>
                  <button
                    className="cut-check-button"
                    type="button"
                    title={piece.cutDone ? 'Marcar pendiente' : 'Marcar cortada'}
                    aria-pressed={piece.cutDone}
                    onClick={() => onTogglePieceCut(piece)}
                  >
                    <IonIcon icon={checkmarkCircleOutline} />
                  </button>
                </article>
              );
            })}
          </div>
        </section>
      ))}
    </section>
  );
}

function SettingsScreen({
  db,
  incomingImport,
  incomingImportError,
  onIncomingImportHandled,
  onImport,
  onResetExamples,
}: {
  db: PlumbingDb;
  incomingImport: PendingImport | null;
  incomingImportError: string;
  onIncomingImportHandled: () => void;
  onImport: () => void;
  onResetExamples: () => void;
}) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [status, setStatus] = useState<TransferStatus | null>(null);
  const [pendingImport, setPendingImport] = useState<PendingImport | null>(null);

  useEffect(() => {
    if (!incomingImport) return;
    setPendingImport(incomingImport);
    onIncomingImportHandled();
  }, [incomingImport, onIncomingImportHandled]);

  useEffect(() => {
    if (incomingImportError) setStatus({ kind: 'error', message: incomingImportError });
  }, [incomingImportError]);

  const exportDatabase = async () => {
    setStatus({ kind: 'working', message: 'Preparando respaldo' });

    try {
      const packages = db.exportPortablePackages();
      const bytes = await createPortableBackupArchive(packages);
      const stats = db.getBackupStats();
      const fileName = `plome-app-respaldo-${new Date().toISOString().slice(0, 10)}.tar.gz`;

      if (Capacitor.isNativePlatform()) {
        const file = await Filesystem.writeFile({
          path: fileName,
          data: uint8ArrayToBase64(bytes),
          directory: Directory.Cache,
        });
        await Share.share({
          files: [file.uri],
          dialogTitle: 'Guardar o compartir respaldo',
        });
      } else {
        downloadBackup(bytes, fileName, 'application/gzip');
      }

      setStatus({ kind: 'success', message: `Respaldo listo: ${formatBackupStats(stats)}` });
    } catch (cause) {
      setStatus({
        kind: 'error',
        message: cause instanceof Error ? cause.message : 'No se pudo exportar el respaldo',
      });
    }
  };

  const selectImportFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;

    event.target.value = '';

    try {
      if (file.size > 100 * 1024 * 1024) {
        throw new Error('El respaldo supera el limite de 100 MB');
      }
      const bytes = new Uint8Array(await file.arrayBuffer());
      setPendingImport({ bytes, fileName: file.name });
    } catch (cause) {
      setStatus({
        kind: 'error',
        message: cause instanceof Error ? cause.message : 'No se pudo leer el respaldo',
      });
    }
  };

  const importDatabase = async () => {
    if (!pendingImport) return;

    const nextImport = pendingImport;
    setPendingImport(null);
    setStatus({ kind: 'working', message: 'Validando e importando respaldo' });

    try {
      const stats = await db.importPortablePackages(await readPortableBackupArchive(nextImport.bytes));
      onImport();
      setStatus({ kind: 'success', message: `Importacion completa: ${formatBackupStats(stats)}` });
    } catch (cause) {
      setStatus({
        kind: 'error',
        message: cause instanceof Error ? cause.message : 'No se pudo importar el respaldo',
      });
    }
  };

  return (
    <section className="settings-screen">
      <div className="settings-card">
        <div className="section-heading">
          <IonIcon icon={checkmarkCircleOutline} />
          <h2>Datos locales</h2>
        </div>
        <div className="settings-list">
          <div>
            <span>Historial</span>
            <strong>2 conversiones</strong>
          </div>
        </div>
      </div>

      <div className="settings-card backup-card">
        <div className="section-heading">
          <IonIcon icon={saveOutline} />
          <h2>Respaldo</h2>
        </div>
        <button
          className="wide-action"
          type="button"
          disabled={status?.kind === 'working'}
          onClick={() => void exportDatabase()}
        >
          <IonIcon icon={downloadOutline} />
          Exportar respaldo
        </button>

        <button
          className="wide-action"
          type="button"
          disabled={status?.kind === 'working'}
          onClick={() => fileInputRef.current?.click()}
        >
          <IonIcon icon={saveOutline} />
          Importar respaldo
        </button>

        {status && (
          <div className={`transfer-status ${status.kind}`} role="status">
            {status.kind === 'working' && <IonSpinner name="crescent" />}
            <span>{status.message}</span>
          </div>
        )}
      </div>

      <button className="wide-action danger-outline" type="button" onClick={onResetExamples}>
        <IonIcon icon={trashOutline} />
        Reiniciar datos
      </button>

      <div className="developer-brand">DVC-Legend Software</div>

      <input
        ref={fileInputRef}
        className="hidden-input"
        type="file"
        accept=".tar.gz,.tgz,application/gzip,application/x-gzip,application/x-compressed-tar"
        onChange={selectImportFile}
      />

      <IonAlert
        isOpen={pendingImport !== null}
        header="Importar respaldo"
        message={`Se reemplazaran todos los datos actuales con "${pendingImport?.fileName ?? ''}".`}
        buttons={[
          { text: 'Cancelar', role: 'cancel' },
          {
            text: 'Importar',
            role: 'confirm',
            handler: () => {
              void importDatabase();
            },
          },
        ]}
        onDidDismiss={() => setPendingImport(null)}
      />
    </section>
  );
}

function PackageOptionsSheet({
  item,
  onClose,
  onEdit,
  onDelete,
}: {
  item: PlumbingPackage;
  onClose: () => void;
  onEdit: () => void;
  onDelete: () => void;
}) {
  return (
    <Sheet title={item.name} onClose={onClose}>
      <div className="sheet-options">
        <button className="wide-action" type="button" onClick={onEdit}>
          <IonIcon icon={createOutline} />
          Editar paquete
        </button>
        <button className="wide-action danger-outline" type="button" onClick={onDelete}>
          <IonIcon icon={trashOutline} />
          Eliminar paquete
        </button>
      </div>
    </Sheet>
  );
}

function DesignSheet({
  item,
  showEditControls,
  viewerOpen,
  onOpenViewer,
  onCloseViewer,
  onClose,
  onSaveDesign,
  onDeleteDesign,
}: {
  item: PlumbingPackage;
  showEditControls: boolean;
  viewerOpen: boolean;
  onOpenViewer: () => void;
  onCloseViewer: () => void;
  onClose: () => void;
  onSaveDesign: (input: PackageDesignInput) => Promise<void> | void;
  onDeleteDesign: () => void;
}) {
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const galleryInputRef = useRef<HTMLInputElement>(null);
  const [working, setWorking] = useState('');
  const [error, setError] = useState('');

  const handleFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0] ?? null;
    event.target.value = '';
    if (!file) return;

    setError('');
    setWorking('Guardando imagen');

    try {
      const input = await imageFileToDesignInput(file);
      await onSaveDesign(input);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'No se pudo guardar la imagen');
    } finally {
      setWorking('');
    }
  };

  const rotateDesign = async () => {
    if (!item.design) return;
    setError('');
    setWorking('Girando imagen');

    try {
      const dataUrl = await rotateImageDataUrl(item.design.dataUrl);
      await onSaveDesign({
        fileName: item.design.fileName,
        fileType: 'image/jpeg',
        dataUrl,
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'No se pudo girar la imagen');
    } finally {
      setWorking('');
    }
  };

  return (
    <Sheet title="Diseño" onClose={onClose}>
      <div className="design-sheet">
        {item.design ? (
          <button className="design-preview" type="button" onClick={onOpenViewer}>
            <img src={item.design.dataUrl} alt={item.design.fileName} />
            <span>{item.design.fileName}</span>
          </button>
        ) : (
          <div className="design-empty">
            <IonIcon icon={imageOutline} />
            <strong>Sin diseño</strong>
          </div>
        )}

        {showEditControls && (
          <>
            <div className="design-actions">
              <button className="wide-action" type="button" disabled={Boolean(working)} onClick={() => cameraInputRef.current?.click()}>
                <IonIcon icon={cameraOutline} />
                Tomar foto
              </button>
              <button className="wide-action" type="button" disabled={Boolean(working)} onClick={() => galleryInputRef.current?.click()}>
                <IonIcon icon={imageOutline} />
                Cargar imagen
              </button>
              <button className="wide-action" type="button" disabled={!item.design || Boolean(working)} onClick={rotateDesign}>
                <IonIcon icon={reloadOutline} />
                Girar
              </button>
            </div>

            {item.design && (
              <button className="wide-action danger-outline" type="button" disabled={Boolean(working)} onClick={onDeleteDesign}>
                <IonIcon icon={trashOutline} />
                Quitar diseño
              </button>
            )}
          </>
        )}

        {working && (
          <div className="inline-status">
            <IonSpinner name="crescent" />
            <span>{working}</span>
          </div>
        )}
        {error && <div className="form-error">{error}</div>}

        <input
          ref={cameraInputRef}
          className="hidden-input"
          type="file"
          accept="image/*"
          capture="environment"
          onChange={handleFile}
        />
        <input ref={galleryInputRef} className="hidden-input" type="file" accept="image/*" onChange={handleFile} />
      </div>

      {viewerOpen && item.design && (
        <DesignViewer
          design={item.design}
          onClose={onCloseViewer}
        />
      )}
    </Sheet>
  );
}

function DesignViewer({
  design,
  onClose,
}: {
  design: PackageDesign;
  onClose: () => void;
}) {
  const [scale, setScale] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const gestureRef = useRef<TouchGestureState>({
    mode: 'none',
    startDistance: 0,
    startOffset: { x: 0, y: 0 },
    startPoint: { x: 0, y: 0 },
    startScale: 1,
  });
  const lastTapRef = useRef(0);

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, []);

  const resetImage = () => {
    setScale(1);
    setOffset({ x: 0, y: 0 });
  };

  const handleTouchStart = (event: TouchEvent<HTMLDivElement>) => {
    if (event.touches.length === 1) {
      const touch = event.touches[0];
      const now = Date.now();

      if (now - lastTapRef.current < 280) {
        resetImage();
        lastTapRef.current = 0;
        return;
      }

      lastTapRef.current = now;
      gestureRef.current = {
        mode: 'pan',
        startDistance: 0,
        startOffset: offset,
        startPoint: { x: touch.clientX, y: touch.clientY },
        startScale: scale,
      };
      return;
    }

    if (event.touches.length === 2) {
      const midpoint = getTouchMidpoint(event.touches);
      gestureRef.current = {
        mode: 'pinch',
        startDistance: getTouchDistance(event.touches),
        startOffset: offset,
        startPoint: midpoint,
        startScale: scale,
      };
    }
  };

  const handleTouchMove = (event: TouchEvent<HTMLDivElement>) => {
    const gesture = gestureRef.current;

    if (event.touches.length === 1 && gesture.mode === 'pan') {
      const touch = event.touches[0];
      const nextOffset = {
        x: gesture.startOffset.x + touch.clientX - gesture.startPoint.x,
        y: gesture.startOffset.y + touch.clientY - gesture.startPoint.y,
      };

      event.preventDefault();
      setOffset(scale > 1 ? nextOffset : { x: 0, y: 0 });
      return;
    }

    if (event.touches.length === 2 && gesture.mode === 'pinch') {
      const distance = getTouchDistance(event.touches);
      const midpoint = getTouchMidpoint(event.touches);
      const nextScale = gesture.startDistance > 0 ? clamp(gesture.startScale * (distance / gesture.startDistance), 1, 4) : scale;
      const nextOffset = {
        x: gesture.startOffset.x + midpoint.x - gesture.startPoint.x,
        y: gesture.startOffset.y + midpoint.y - gesture.startPoint.y,
      };

      event.preventDefault();
      setScale(Number(nextScale.toFixed(2)));
      setOffset(nextScale > 1 ? nextOffset : { x: 0, y: 0 });
    }
  };

  const handleTouchEnd = (event: TouchEvent<HTMLDivElement>) => {
    if (event.touches.length === 0) {
      gestureRef.current = {
        mode: 'none',
        startDistance: 0,
        startOffset: offset,
        startPoint: { x: 0, y: 0 },
        startScale: scale,
      };
      if (scale <= 1) setOffset({ x: 0, y: 0 });
      return;
    }

    if (event.touches.length === 1) {
      const touch = event.touches[0];
      gestureRef.current = {
        mode: 'pan',
        startDistance: 0,
        startOffset: offset,
        startPoint: { x: touch.clientX, y: touch.clientY },
        startScale: scale,
      };
    }
  };

  return (
    <div className="design-viewer" role="dialog" aria-modal="true">
      <div className="design-viewer-topbar">
        <strong>{design.fileName}</strong>
        <button className="icon-button" type="button" title="Cerrar" onClick={onClose}>
          <IonIcon icon={closeOutline} />
        </button>
      </div>

      <div
        className="design-viewer-stage"
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        onTouchCancel={handleTouchEnd}
      >
        <img
          src={design.dataUrl}
          alt={design.fileName}
          style={{
            transform: `translate3d(${offset.x}px, ${offset.y}px, 0) scale(${scale})`,
          }}
        />
      </div>
    </div>
  );
}

function PackageSheet({
  form,
  onClose,
  onSave,
}: {
  form: PackageFormState;
  onClose: () => void;
  onSave: (form: PackageFormState) => void;
}) {
  const [name, setName] = useState(form.name);

  return (
    <Sheet title={form.mode === 'create' ? 'Nuevo paquete' : 'Editar paquete'} onClose={onClose}>
      <form
        className="sheet-form"
        onSubmit={(event) => {
          event.preventDefault();
          onSave({ ...form, name });
        }}
      >
        <label className="field">
          <span>Nombre</span>
          <input autoFocus value={name} placeholder="Lavabo" onChange={(event) => setName(event.target.value)} />
        </label>
        <button className="primary-button full" type="submit" disabled={!name.trim()}>
          <IonIcon icon={saveOutline} />
          Guardar
        </button>
      </form>
    </Sheet>
  );
}

function GroupSheet({
  form,
  onClose,
  onSave,
}: {
  form: GroupFormState;
  onClose: () => void;
  onSave: (form: GroupFormState) => void;
}) {
  const [pipeSize, setPipeSize] = useState(form.pipeSize);

  return (
    <Sheet title={form.mode === 'create' ? 'Nuevo tubo' : 'Editar tubo'} onClose={onClose}>
      <form
        className="sheet-form"
        onSubmit={(event) => {
          event.preventDefault();
          onSave({ ...form, pipeSize });
        }}
      >
        <label className="field">
          <span>Tamano en pulgadas</span>
          <input
            autoFocus
            value={pipeSize}
            inputMode="text"
            autoCapitalize="off"
            autoComplete="off"
            spellCheck={false}
            placeholder="1 1/2"
            onChange={(event) => setPipeSize(event.target.value)}
          />
        </label>
        <button className="primary-button full" type="submit" disabled={!pipeSize.trim()}>
          <IonIcon icon={saveOutline} />
          Guardar
        </button>
      </form>
    </Sheet>
  );
}

function PieceSheet({
  form,
  onClose,
  onSave,
}: {
  form: PieceFormState;
  onClose: () => void;
  onSave: (form: PieceFormState) => void;
}) {
  const [name, setName] = useState(form.name);
  const [quantityText, setQuantityText] = useState(String(form.quantity));
  const [lengthInches, setLengthInches] = useState(form.lengthInches);
  const millimeters = formatMillimeters(inchesToMillimeters(lengthInches));
  const cleanQuantity = quantityText.trim();
  const quantityValue = Number(cleanQuantity);
  const validQuantity = cleanQuantity !== '' && Number.isInteger(quantityValue) && quantityValue >= 1;
  const valid = Boolean(name.trim() && validQuantity && parseInches(lengthInches) !== null);

  const updateQuantity = (value: string) => {
    setQuantityText(value.replace(/\D/g, ''));
  };

  const stepQuantity = (amount: number) => {
    const base = validQuantity ? quantityValue : 0;
    setQuantityText(String(Math.max(1, base + amount)));
  };

  return (
    <Sheet title={form.mode === 'create' ? 'Nueva pieza' : 'Editar pieza'} onClose={onClose}>
      <form
        className="sheet-form"
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          if (!valid) return;
          onSave({ ...form, name, quantity: quantityValue, lengthInches });
        }}
      >
        <label className="field">
          <span>Nombre</span>
          <input autoFocus value={name} placeholder="Pieza A" onChange={(event) => setName(event.target.value)} />
        </label>
        <div className="two-columns">
          <label className="field">
            <span>Cantidad</span>
            <div className="quantity-stepper">
              <button
                type="button"
                className="stepper-button"
                title="Disminuir cantidad"
                disabled={!validQuantity || quantityValue <= 1}
                onClick={() => stepQuantity(-1)}
              >
                <IonIcon icon={removeOutline} />
              </button>
              <input
                value={quantityText}
                inputMode="numeric"
                autoComplete="off"
                pattern="[0-9]*"
                placeholder="1"
                onChange={(event) => updateQuantity(event.target.value)}
              />
              <button
                type="button"
                className="stepper-button"
                title="Aumentar cantidad"
                onClick={() => stepQuantity(1)}
              >
                <IonIcon icon={addOutline} />
              </button>
            </div>
          </label>
          <label className="field">
            <span>Pulgadas</span>
            <input
              value={lengthInches}
              inputMode="text"
              autoCapitalize="off"
              autoComplete="off"
              spellCheck={false}
              placeholder="8"
              onChange={(event) => setLengthInches(event.target.value)}
            />
          </label>
        </div>
        <div className="result-strip compact">
          <span>Milimetros</span>
          <strong>{millimeters || '--'} mm</strong>
        </div>
        <button className="primary-button full" type="submit" disabled={!valid}>
          <IonIcon icon={saveOutline} />
          Guardar
        </button>
      </form>
    </Sheet>
  );
}

function Sheet({ title, children, onClose }: { title: string; children: React.ReactNode; onClose: () => void }) {
  return (
    <div className="sheet-backdrop" role="dialog" aria-modal="true">
      <div className="sheet">
        <div className="sheet-header">
          <h2>{title}</h2>
          <button className="icon-button" type="button" title="Cerrar" onClick={onClose}>
            <IonIcon icon={closeOutline} />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

function TabButton({
  active,
  icon,
  label,
  onClick,
}: {
  active: boolean;
  icon: string;
  label: string;
  onClick: () => void;
}) {
  return (
    <button className={active ? 'active' : ''} type="button" onClick={onClick}>
      <IonIcon icon={icon} />
      <span>{label}</span>
    </button>
  );
}

function EmptyState({ title }: { title: string }) {
  return <div className="empty-state">{title}</div>;
}

function readHistory(): ConversionHistoryItem[] {
  try {
    const raw = localStorage.getItem(HISTORY_KEY);
    return raw
      ? (JSON.parse(raw) as ConversionHistoryItem[])
          .filter((item) => item?.id && canStoreConversion(item.inches ?? '', item.millimeters ?? ''))
          .slice(0, HISTORY_LIMIT)
      : [];
  } catch {
    return [];
  }
}

function canStoreConversion(inches: string, millimeters: string): boolean {
  const cleanInches = inches.trim();
  const cleanMillimeters = millimeters.trim();
  const inchesValue = parseInches(cleanInches);
  const millimetersValue = millimetersToInches(cleanMillimeters);

  return Boolean(
    cleanInches &&
      cleanMillimeters &&
      inchesValue !== null &&
      millimetersValue !== null &&
      inchesValue > 0 &&
      millimetersValue > 0,
  );
}

function downloadBackup(bytes: Uint8Array, fileName: string, mimeType: string): void {
  const body = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const blob = new Blob([body], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

function uint8ArrayToBase64(bytes: Uint8Array): string {
  const chunkSize = 32_768;
  let binary = '';

  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }

  return window.btoa(binary);
}

function base64ToUint8Array(value: string): Uint8Array {
  const binary = window.atob(value);
  const bytes = new Uint8Array(binary.length);

  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }

  return bytes;
}

function formatBackupStats(stats: DatabaseBackupStats): string {
  return `${stats.packageCount} paquetes | ${stats.groupCount} tubos | ${stats.pieceCount} piezas | ${stats.designCount} disenos`;
}

async function imageFileToDesignInput(file: File): Promise<PackageDesignInput> {
  if (!file.type.startsWith('image/')) {
    throw new Error('Selecciona una imagen valida');
  }

  const original = await readFileAsDataUrl(file);
  const dataUrl = await resizeImageDataUrl(original);

  return {
    fileName: cleanDesignFileName(file.name),
    fileType: 'image/jpeg',
    dataUrl,
  };
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error('No se pudo leer la imagen'));
    reader.readAsDataURL(file);
  });
}

function loadImage(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('No se pudo abrir la imagen'));
    image.src = dataUrl;
  });
}

async function resizeImageDataUrl(dataUrl: string, maxSide = 1800): Promise<string> {
  const image = await loadImage(dataUrl);
  const sourceWidth = image.naturalWidth || image.width;
  const sourceHeight = image.naturalHeight || image.height;
  const scale = Math.min(1, maxSide / Math.max(sourceWidth, sourceHeight));
  const width = Math.max(1, Math.round(sourceWidth * scale));
  const height = Math.max(1, Math.round(sourceHeight * scale));
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');

  if (!context) throw new Error('No se pudo preparar la imagen');

  canvas.width = width;
  canvas.height = height;
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, width, height);
  context.drawImage(image, 0, 0, width, height);

  return canvas.toDataURL('image/jpeg', 0.86);
}

async function rotateImageDataUrl(dataUrl: string): Promise<string> {
  const image = await loadImage(dataUrl);
  const sourceWidth = image.naturalWidth || image.width;
  const sourceHeight = image.naturalHeight || image.height;
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');

  if (!context) throw new Error('No se pudo girar la imagen');

  canvas.width = sourceHeight;
  canvas.height = sourceWidth;
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.translate(canvas.width / 2, canvas.height / 2);
  context.rotate(Math.PI / 2);
  context.drawImage(image, -sourceWidth / 2, -sourceHeight / 2, sourceWidth, sourceHeight);

  return canvas.toDataURL('image/jpeg', 0.9);
}

function cleanDesignFileName(fileName: string): string {
  const clean = fileName.trim();
  if (!clean) return `diseno-${new Date().toISOString().slice(0, 10)}.jpg`;
  return clean.replace(/\.[^.]+$/, '') + '.jpg';
}

function getTouchDistance(touches: TouchEvent<HTMLDivElement>['touches']): number {
  const first = touches[0];
  const second = touches[1];
  return Math.hypot(second.clientX - first.clientX, second.clientY - first.clientY);
}

function getTouchMidpoint(touches: TouchEvent<HTMLDivElement>['touches']): TouchPoint {
  const first = touches[0];
  const second = touches[1];
  return {
    x: (first.clientX + second.clientX) / 2,
    y: (first.clientY + second.clientY) / 2,
  };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}
