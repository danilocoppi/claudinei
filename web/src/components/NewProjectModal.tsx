import {useEngineOrder} from '../engineOrder'
import { useTemporaryText } from '../temporaryText'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import type { Project, ProjectProfile } from '../types'
import { createProject, updateProject, setProjectEngines, setProjectProfile, fetchProjects, fetchDefaultFolder, fetchGroups, fetchSectors } from '../api'
import { applyPlacement, type Placement, type PlacementMemo } from '../placement'
import { folderSlug } from '../folderName'
import { useStore } from '../store'
import { defaultListed, listedOf } from '../terminalEngines'
import { FolderPicker } from './FolderPicker'
import { IconPicker } from './IconPicker'
import { ColorField } from './ColorField'
import { ProjectPreviewCard } from './ProjectPreviewCard'
import { Icon } from './Icon'
import { EngineIcon } from './EngineIcon'
import { modelDisplayName } from '../../../shared/engine-options'

/** Rótulos dos modelos do Claude (os mesmos do seletor da sessão). */
const MODEL_KEY: Record<string, string> = { fable: 'session.modelFable', opus: 'session.modelOpus', sonnet: 'session.modelSonnet', haiku: 'session.modelHaiku' }
/** Modelos dos subagentes no perfil; '' = herdar o do chat. */
const SUBAGENT_MODELS = ['', 'sonnet', 'haiku', 'opus']

export function NewProjectModal({ onClose, editProject }: { onClose: () => void; editProject?: Project }) {
  const { t } = useTranslation()
  const setProjects = useStore((s) => s.setProjects)
  const setGroups = useStore((s) => s.setGroups)
  const setSectors = useStore((s) => s.setSectors)
  const groups = useStore((s) => s.groups)
  const sectors = useStore((s) => s.sectors)
  const engines = useStore((s) => s.engines)
  // Onde o terminal novo fica. Uma escolha só: o pertencimento é único no servidor.
  const [where, setWhere] = useState('root')
  const [placeName, setPlaceName] = useState('')
  const [groupSector, setGroupSector] = useState('')
  // Criado mas não posicionado (a 2ª etapa falhou): a retentativa só refaz a
  // etapa que faltou — sem isto, "Criar" de novo duplicaria o terminal.
  const [createdId, setCreatedId] = useState<number | null>(null)
  const memo = useRef<PlacementMemo>({})
  const [name, setName] = useState(editProject?.name ?? '')
  const [path, setPath] = useState(editProject?.path ?? '')
  const [icon, setIcon] = useState(editProject?.icon ?? '📁')
  const [color, setColor] = useState(editProject?.color ?? '#7c5cff')
  const [error, setError] = useState('')
  const [showFolder, setShowFolder] = useState(false)
  const [showEmoji, setShowEmoji] = useState(false)
  // Pasta nova: `path` vira a pasta-base e o nome da pasta acompanha o do
  // terminal até o operador editá-lo — depois disso, o que ele escreveu vale.
  const [newFolder, setNewFolder] = useState(false)
  const [folderName, setFolderName] = useState('')
  const folderTouched = useRef(false)
  // A pasta padrão chega do servidor depois do primeiro render; se o operador já
  // escolheu outra no seletor, a resposta atrasada não passa por cima.
  const pathTouched = useRef(false)
  useEffect(() => {
    if (editProject) return
    void fetchDefaultFolder()
      .then((d) => { if (!pathTouched.current && d?.effective) setPath(d.effective) })
      .catch(() => { /* sem pasta padrão: o campo começa vazio, como antes */ })
  }, [editProject])

  // Motores do terminal. Na edição, a lista dele; na criação, `null` até o
  // operador mexer, e vale o padrão do catálogo atual (que pode chegar depois).
  const savedEngines = editProject ? listedOf(editProject) : null
  const [picked, setPicked] = useState<string[] | null>(savedEngines)
  const checked = picked ?? defaultListed(engines)
  const {hidden}=useEngineOrder()
  const optional = engines.filter(e => (hidden.includes(e.id) || e.available === false) && !checked.includes(e.id))
  const untested = 'ACP · ' + t('motors.unverified')
  // O que não cabe ao lado do nome vai embaixo dele: a frase do Pi, ao lado, espremia o nome até uma letra por linha.
  // `grouped`: na lista dos outros, o que vale para todos os ACP é dito uma vez, acima deles.
  const row = (e:typeof engines[number], grouped = false) => {
    const missing = e.available === false, note = missing && e.id==='pi' ? t('chat.acpPi') : e.acp && !grouped ? untested : ''
    return <label key={e.id} className="engine-row">
      <input type="checkbox" checked={checked.includes(e.id)} disabled={createdId !== null}
             onChange={() => toggleEngine(e.id)} />
      <EngineIcon icon={e.icon} />
      <span className="engine-row__name">{e.label}{note && <small>{note}</small>}</span>
      {missing && e.id!=='pi' && <span className="engine-row__state">{t('chat.engineNotInstalled')}</span>}
    </label>
  }
  const toggleEngine = (id: string) => setPicked((cur) => {
    const base = cur ?? defaultListed(engines)
    return base.includes(id) ? base.filter((x) => x !== id) : [...base, id]
  })
  // Sem catálogo (ainda não carregou), não há o que marcar: o formulário não
  // trava nem mexe na lista.
  const catalogReady = engines.length > 0
  // Ids gravados que esta tela não conhece (motor de outra versão) voltam ao salvar.
  const unknownIds = (savedEngines ?? []).filter((id) => !engines.some((e) => e.id === id))
  const checkedKnown = engines.filter((e) => checked.includes(e.id)).map((e) => e.id)
  const enginesToSave = [...checkedKnown, ...unknownIds]
  const noEngine = catalogReady && checkedKnown.length === 0
  const enginesChanged = !!savedEngines
    && (enginesToSave.length !== savedEngines.length || enginesToSave.some((id) => !savedEngines.includes(id)))

  // Perfil (Claude), só na edição: '' nos selects = padrão do Claude Code / herdar (null no servidor).
  const claudeMeta = engines.find((e) => e.id === 'claude')
  const savedProfile = {
    claudeModel: editProject?.claudeModel ?? '', claudeEffort: editProject?.claudeEffort ?? '', subagentModel: editProject?.subagentModel ?? '',
  }
  const [profile, setProfile] = useState(savedProfile)
  const profileChanged = (Object.keys(savedProfile) as (keyof typeof savedProfile)[]).some((k) => profile[k] !== savedProfile[k])
  const showProfile = !!editProject && !!claudeMeta && checked.includes('claude')
  const profileModels = (claudeMeta?.models ?? []).filter((m) => m !== '')
  // O ultracode vale só por sessão (a flag do launch não o aceita); 'auto' é o padrão.
  const profileEfforts = (claudeMeta?.efforts ?? []).filter((e) => e !== 'auto' && e !== 'ultracode')
  const modelLabel = (m: string) => (MODEL_KEY[m] ? t(MODEL_KEY[m] as 'session.modelOpus') : modelDisplayName(claudeMeta, m))

  const changeName = (value: string) => {
    setName(value)
    if (!folderTouched.current) setFolderName(folderSlug(value))
  }
  const folder = folderName.trim()
  useTemporaryText('project', createdId === null && (
    name !== (editProject?.name ?? '') || (newFolder && !!folder) || pathTouched.current ||
    enginesChanged || profileChanged || color !== (editProject?.color ?? '#7c5cff') || icon !== (editProject?.icon ?? '📁')
  ))

  // O banco não recusa mais pasta repetida (dois terminais na mesma pasta são
  // dois projetos). Quem cria duplicata por engano descobre aqui, e quem quer de
  // propósito só segue em frente. Com pasta nova, `path` é só a base.
  const pastaJaUsada = useStore((s) => !editProject && !newFolder && !!path && s.projects.some((p) => p.path === path))

  const placeLabel = placeName.trim()
  const placement = (): Placement => {
    if (where === 'new-sector') return { kind: 'new-sector', name: placeLabel }
    if (where === 'new-group') return { kind: 'new-group', name: placeLabel, sectorId: groupSector ? Number(groupSector) : null }
    const [kind, id] = where.split(':')
    if ((kind === 'sector' || kind === 'group') && id) return { kind, id: Number(id) }
    return { kind: 'root' }
  }
  const needsPlaceName = !editProject && (where === 'new-sector' || where === 'new-group')

  // Grupo e setor novos não aparecem na lateral sem recarregar a árvore inteira.
  const refetchTree = async () => {
    setProjects(await fetchProjects())
    if (!editProject) {
      setGroups(await fetchGroups())
      setSectors(await fetchSectors())
    }
  }

  // Fechar depois de um posicionamento que falhou ainda precisa mostrar o terminal criado.
  const close = () => {
    if (createdId !== null) void refetchTree().catch(() => {})
    onClose()
  }

  const submit = async () => {
    setError('')
    let id = createdId
    try {
      if (editProject) {
        await updateProject(editProject.id, { name, icon, color })
        if (enginesChanged) {
          // A rota não avisa as outras telas: o Project devolvido entra no store aqui.
          const updated = await setProjectEngines(editProject.id, enginesToSave)
          setProjects(useStore.getState().projects.map((p) => (p.id === updated.id ? updated : p)))
        }
        if (showProfile && profileChanged) {
          const body: ProjectProfile = {
            claudeModel: profile.claudeModel || null, claudeEffort: profile.claudeEffort || null, subagentModel: profile.subagentModel || null,
          }
          const updated = await setProjectProfile(editProject.id, body)
          setProjects(useStore.getState().projects.map((p) => (p.id === updated.id ? updated : p)))
        }
        await refetchTree()
        onClose()
        return
      }
      if (id === null) {
        id = (await createProject({
          name, path, icon, color,
          ...(newFolder ? { newFolder: folder } : {}),
          ...(catalogReady ? { engines: enginesToSave } : {}),
        })).id
        setCreatedId(id)
      }
    } catch (err) {
      setError((err as Error).message)
      return
    }
    try {
      await applyPlacement(id, placement(), memo.current)
    } catch (err) {
      await refetchTree().catch(() => {})
      setError(t('modal.placementFailed', { msg: (err as Error).message }))
      return
    }
    await refetchTree().catch(() => {})
    onClose()
  }

  // Portal: a .sidebar tem backdrop-filter (vira containing block de
  // position:fixed) — sem portal o overlay fica preso dentro dela.
  return createPortal(
    <div className="modal-overlay" onClick={(e) => { if (e.target === e.currentTarget) close() }}>
      <div className="glass project-modal" style={{ width: 460, borderRadius: 16, padding: 20, cursor: 'default' }} onClick={(e) => e.stopPropagation()}>
        <h3 style={{ marginTop: 0 }}>{editProject ? t('modal.editTerminal') : t('modal.newProject')}</h3>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <input placeholder={t('modal.namePlaceholder')} value={name} disabled={createdId !== null} onChange={(e) => changeName(e.target.value)} />

          {editProject ? (
            <div style={{ color: 'var(--text-dim)', fontSize: 13, padding: '8px 2px' }}>📁 <span>{path}</span></div>
          ) : (
            <button className="ghost" style={{ textAlign: 'left' }} disabled={createdId !== null} onClick={() => setShowFolder(true)}>
              {path ? <>📁 <span>{path}</span></> : t('modal.choosePath')}
            </button>
          )}

          {!editProject && (
            <label className="new-folder__toggle">
              <input type="checkbox" checked={newFolder} onChange={(e) => setNewFolder(e.target.checked)} />
              <span>{t('modal.newFolder')}</span>
            </label>
          )}
          {!editProject && newFolder && (
            <div className="new-folder">
              <input aria-label={t('modal.newFolderName')} placeholder={t('modal.newFolderName')} value={folderName}
                     onChange={(e) => { folderTouched.current = true; setFolderName(e.target.value) }} />
              {folder && path && (
                <span className="new-folder__preview">{t('modal.newFolderPreview', { path: `${path.replace(/\/+$/, '')}/${folder}` })}</span>
              )}
            </div>
          )}

          <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
            <button className="ghost" aria-label={t('icons.title')} onClick={() => setShowEmoji(true)} style={{ width: 48 }}><Icon value={icon} size={20} /></button>
            <ColorField value={color} onChange={setColor} />
          </div>

          {!editProject && (
            <div className="placement">
              <label className="placement__row">
                <span>{t('modal.placement')}</span>
                <select data-testid="new-terminal-placement" value={where}
                        onChange={(e) => { setWhere(e.target.value); memo.current = {} }}>
                  <option value="root">{t('modal.placementRoot')}</option>
                  {sectors.length > 0 && (
                    <optgroup label={t('modal.placementSectors')}>
                      {sectors.map((sec) => <option key={sec.id} value={`sector:${sec.id}`}>{sec.name}</option>)}
                    </optgroup>
                  )}
                  {groups.length > 0 && (
                    <optgroup label={t('modal.placementGroups')}>
                      {groups.map((g) => {
                        // Grupo dentro de setor: o setor no rótulo desfaz a ambiguidade
                        // de dois grupos com o mesmo nome em setores diferentes.
                        const sec = g.sectorId ? sectors.find((s) => s.id === g.sectorId) : undefined
                        return <option key={g.id} value={`group:${g.id}`}>{sec ? `${sec.name} › ${g.name}` : g.name}</option>
                      })}
                    </optgroup>
                  )}
                  <optgroup label={t('modal.placementCreate')}>
                    <option value="new-sector">{t('modal.placementNewSector')}</option>
                    <option value="new-group">{t('modal.placementNewGroup')}</option>
                  </optgroup>
                </select>
              </label>
              {needsPlaceName && (
                <input data-testid="new-terminal-place-name" value={placeName}
                       placeholder={t(where === 'new-sector' ? 'sidebar.newSectorPlaceholder' : 'sidebar.newGroupPlaceholder')}
                       onChange={(e) => setPlaceName(e.target.value)} />
              )}
              {where === 'new-group' && sectors.length > 0 && (
                <label className="placement__row">
                  <span>{t('modal.placementGroupSector')}</span>
                  <select data-testid="new-terminal-group-sector" value={groupSector} onChange={(e) => setGroupSector(e.target.value)}>
                    <option value="">{t('sidebar.noSector')}</option>
                    {sectors.map((sec) => <option key={sec.id} value={String(sec.id)}>{sec.name}</option>)}
                  </select>
                </label>
              )}
            </div>
          )}

          {catalogReady && (
            <div className="project-engines" role="group" aria-label={t('project.engines')}>
              <div className="project-engines__title">{t('project.engines')}</div>
              <div className="project-engines__hint">{t('project.enginesHint')}</div>
              {engines.filter(e=>!optional.includes(e)).map(e=>row(e))}
              {!!optional.length && <details>
                <summary>{t('motors.more')} ({optional.length})</summary>
                {optional.filter(e=>!e.acp).map(e=>row(e))}
                {optional.some(e=>e.acp) && <div className="project-engines__hint project-engines__group">{untested}</div>}
                {optional.filter(e=>e.acp).map(e=>row(e,true))}
              </details>}
              {engines.some(e=>e.acp && checked.includes(e.id)) && <small>{t('chat.acpIntro')}</small>}
              {noEngine && <span style={{ color: 'var(--err)', fontSize: 13 }}>{t('project.enginesRequired')}</span>}
            </div>
          )}

          {showProfile && (
            <div className="project-profile" role="group" aria-label={t('project.profile')}>
              <div className="project-engines__title">{t('project.profile')}</div>
              <div className="project-engines__hint">{t('project.profileHint')}</div>
              <label className="placement__row">
                <span>{t('project.profileModel')}</span>
                <select value={profile.claudeModel} onChange={(e) => setProfile((p) => ({ ...p, claudeModel: e.target.value }))}>
                  <option value="">{t('project.profileClaudeDefault')}</option>
                  {profileModels.map((m) => <option key={m} value={m}>{modelLabel(m)}</option>)}
                </select>
              </label>
              <label className="placement__row">
                <span>{t('project.profileEffort')}</span>
                <select value={profile.claudeEffort} onChange={(e) => setProfile((p) => ({ ...p, claudeEffort: e.target.value }))}>
                  <option value="">{t('project.profileClaudeDefault')}</option>
                  {profileEfforts.map((lvl) => <option key={lvl} value={lvl}>{lvl}</option>)}
                </select>
              </label>
              <label className="placement__row">
                <span>{t('project.profileSubagents')}</span>
                <select value={profile.subagentModel} onChange={(e) => setProfile((p) => ({ ...p, subagentModel: e.target.value }))}>
                  {SUBAGENT_MODELS.map((m) => <option key={m || 'inherit'} value={m}>{m ? modelLabel(m) : t('project.profileInherit')}</option>)}
                  <option value="adaptive">{t('project.adaptive')}</option>
                </select>
              </label>
              {profile.subagentModel && (
                <span className="project-profile__warn" data-testid="profile-subagent-warning">{t('project.profileSubagentWarning')}</span>
              )}
              {profile.subagentModel === 'adaptive' && <small>{t('project.adaptiveHelp')}</small>}
            </div>
          )}

          <div style={{ marginTop: 4 }}>
            <div style={{ fontSize: 12, color: 'var(--text-dim)', marginBottom: 6 }}>{t('common.preview')}</div>
            <ProjectPreviewCard name={name} icon={icon} color={color} />
          </div>

          {pastaJaUsada && (
            <span style={{ color: 'var(--warn)', fontSize: 13 }}>{t('modal.sharedPathWarning')}</span>
          )}
          {error && <span style={{ color: 'var(--err)' }}>{error}</span>}
          <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
            <button className="ghost" onClick={close}>{t('common.cancel')}</button>
            <button disabled={!name || !path || (newFolder && !folder) || (needsPlaceName && !placeLabel) || noEngine} onClick={submit}>
              {editProject ? t('common.save') : createdId !== null ? t('modal.retry') : t('common.create')}
            </button>
          </div>
        </div>
      </div>

      {showFolder && (
        <FolderPicker
          initialPath={path || undefined}
          onSelect={(p) => { pathTouched.current = true; setPath(p); setShowFolder(false) }}
          onClose={() => setShowFolder(false)}
        />
      )}
      {showEmoji && (
        <IconPicker value={icon} onSelect={setIcon} onClose={() => setShowEmoji(false)} />
      )}
    </div>,
    document.body,
  )
}
