import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { api } from '../lib/api';
import type { Project, ProjectUserSummary, User, ProjectCreate } from '../lib/api';
import { Navbar, Footer } from '../components/Layout';
import { Button, EmptyState, Input, LoadingSpinner, Textarea, GuidancePanel } from '../components/ui';
import { Logo } from '../components/Logo';
import { useAuth } from '../lib/useAuth';
import { Search, Mail, Plus, Users, X, Filter, Edit2, Trash2, Upload, Image as ImageIcon, LayoutGrid, Grid2x2, List, ArrowRight, Layers, ChevronDown, ChevronRight } from 'lucide-react';
import {
    buildProjectTeamMembers,
    type RoleTagValue,
    formatTagLabel,
    getNonRoleTags,
    getRoleTags,
    isRoleTag,
    normalizeProjectTags,
} from '../lib/projectAccess';

type ProjectViewMode = 'grid' | 'compact' | 'list';
type ProjectSortKey = 'updated' | 'name' | 'status' | 'team';

const PROJECT_SORT_OPTIONS: { value: ProjectSortKey; label: string }[] = [
    { value: 'updated', label: 'Recently updated' },
    { value: 'name', label: 'Name (A–Z)' },
    { value: 'status', label: 'Status' },
    { value: 'team', label: 'Team size' },
];

const PROJECT_STATUS_ORDER: Record<Project['status'], number> = {
    active: 0,
    planned: 1,
    on_hold: 2,
    completed: 3,
};

const PROJECT_STATUS_GROUPS: { value: Project['status']; label: string }[] = [
    { value: 'active', label: 'Active' },
    { value: 'planned', label: 'Planned' },
    { value: 'on_hold', label: 'On hold' },
    { value: 'completed', label: 'Completed' },
];

const ROLE_TAG_OPTIONS: Array<{ value: RoleTagValue; label: string; description: string }> = [
    { value: 'volunteer', label: 'Volunteer', description: 'Visible volunteer tag' },
    { value: 'team_lead', label: 'Team Lead', description: 'Visible team-lead tag' },
    { value: 'admin', label: 'Admin', description: 'Visible admin tag' },
];

export default function ProjectsPage() {
    const navigate = useNavigate();
    const location = useLocation();
    const { user, canManageOperations } = useAuth();
    const canCreateProjects = Boolean(user);
    const [projects, setProjects] = useState<Project[]>([]);
    const [isLoading, setIsLoading] = useState(true);
    const [filterStatus, setFilterStatus] = useState<string>('all');
    const [searchQuery, setSearchQuery] = useState('');
    const [viewMode, setViewMode] = useState<ProjectViewMode>(() => {
        const saved = typeof window !== 'undefined' ? window.localStorage.getItem('projectsViewMode') : null;
        return saved === 'list' || saved === 'compact' ? saved : 'grid';
    });
    const changeViewMode = (mode: ProjectViewMode) => {
        setViewMode(mode);
        try { window.localStorage.setItem('projectsViewMode', mode); } catch { /* ignore */ }
    };
    const [sortBy, setSortBy] = useState<ProjectSortKey>(() => {
        const saved = typeof window !== 'undefined' ? window.localStorage.getItem('projectsSortBy') : null;
        return saved === 'name' || saved === 'status' || saved === 'team' ? saved : 'updated';
    });
    const changeSortBy = (key: ProjectSortKey) => {
        setSortBy(key);
        try { window.localStorage.setItem('projectsSortBy', key); } catch { /* ignore */ }
    };
    const [groupByStatus, setGroupByStatus] = useState<boolean>(() => (
        typeof window !== 'undefined' && window.localStorage.getItem('projectsGroupByStatus') === 'true'
    ));
    const toggleGroupByStatus = () => {
        setGroupByStatus((value) => {
            const next = !value;
            try { window.localStorage.setItem('projectsGroupByStatus', String(next)); } catch { /* ignore */ }
            return next;
        });
    };
    const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(new Set());
    const toggleGroupCollapsed = (status: string) => {
        setCollapsedGroups((prev) => {
            const next = new Set(prev);
            if (next.has(status)) next.delete(status); else next.add(status);
            return next;
        });
    };
    const [successMessage, setSuccessMessage] = useState('');

    // Create/Edit Modal State
    const [showCreateModal, setShowCreateModal] = useState(false);
    const [editingProject, setEditingProject] = useState<Project | null>(null);
    const [projectForm, setProjectForm] = useState<Partial<ProjectCreate>>({ name: '', description: '', status: 'planned', member_ids: [] });
    const [isSaving, setIsSaving] = useState(false);
    const [isUploading, setIsUploading] = useState(false);

    const [users, setUsers] = useState<User[]>([]);
    const assignableUsers = users.filter((user) => user.is_active);

    useEffect(() => {
        const state = location.state as { successMessage?: string } | null;
        if (!state?.successMessage) {
            return;
        }

        setSuccessMessage(state.successMessage);
        navigate(location.pathname + location.search, { replace: true, state: null });
    }, [location.pathname, location.search, location.state, navigate]);

    useEffect(() => {
        const loadData = async () => {
            setIsLoading(true);
            try {
                const projectsPromise = api.getProjects();
                const usersPromise = canManageOperations ? api.getAllUsers({ is_active: true }) : Promise.resolve([]);
                const [projectsData, usersData] = await Promise.all([projectsPromise, usersPromise]);
                setProjects(projectsData);
                setUsers(usersData);
            } catch (error) {
                console.error('Failed to load data', error);
            } finally {
                setIsLoading(false);
            }
        };

        loadData();
    }, [canManageOperations]);

    const loadData = async () => {
        setIsLoading(true);
        try {
            const projectsPromise = api.getProjects();
            const usersPromise = canManageOperations ? api.getAllUsers({ is_active: true }) : Promise.resolve([]);
            const [projectsData, usersData] = await Promise.all([projectsPromise, usersPromise]);
            setProjects(projectsData);
            setUsers(usersData);
        } catch (error) {
            console.error('Failed to load data', error);
        } finally {
            setIsLoading(false);
        }
    };

    const handleImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (!file) return;

        setIsUploading(true);
        try {
            const result = await api.uploadProjectImage(file);
            setProjectForm(prev => ({ ...prev, banner_image: result.url }));
        } catch (error) {
            console.error('Failed to upload image', error);
            alert('Failed to upload image');
        } finally {
            setIsUploading(false);
        }
    };

    const handleSaveProject = async (e: React.FormEvent) => {
        e.preventDefault();
        setIsSaving(true);
        try {
            const payload: Partial<ProjectCreate> = {
                ...projectForm,
                tags: normalizeProjectTags(projectForm.tags),
                // Ensure empty strings are undefined for optional fields
                lead_id: projectForm.lead_id || undefined
            };

            if (!canManageOperations) {
                delete payload.lead_id;
                delete payload.member_ids;
            }

            if (editingProject) {
                await api.updateProject(editingProject.id, payload as Partial<ProjectCreate>);
            } else {
                await api.createProject(payload as ProjectCreate);
            }
            closeModal();
            loadData();
        } catch (error) {
            console.error('Failed to save project', error);
            alert('Failed to save project. Please check your inputs.');
        } finally {
            setIsSaving(false);
        }
    };

    const handleDeleteProject = async (projectId: string) => {
        if (!window.confirm('Are you sure you want to delete this project? This action cannot be undone.')) return;
        try {
            await api.deleteProject(projectId);
            loadData();
        } catch (error) {
            console.error('Failed to delete project', error);
            alert('Failed to delete project.');
        }
    };

    const openCreateModal = () => {
        setEditingProject(null);
        setProjectForm({ name: '', description: '', status: 'planned', tags: [], member_ids: [] });
        setShowCreateModal(true);
    };

    const openEditModal = (project: Project) => {
        setEditingProject(project);
        setProjectForm({
            name: project.name,
            description: project.description,
            status: project.status,
            tags: normalizeProjectTags(project.tags),
            banner_image: project.banner_image,
            lead_id: project.lead?.id,
            member_ids: project.members.map(m => m.id)
        });
        setShowCreateModal(true);
    };

    const closeModal = () => {
        setShowCreateModal(false);
        setEditingProject(null);
        setProjectForm({ name: '', description: '', status: 'planned', tags: [], member_ids: [] });
    };

    const toggleRoleTag = (tag: RoleTagValue) => {
        setProjectForm((prev) => {
            const currentTags = normalizeProjectTags(prev.tags);
            const nextTags = currentTags.includes(tag)
                ? currentTags.filter((existingTag) => existingTag !== tag)
                : [...currentTags, tag];

            return { ...prev, tags: nextTags };
        });
    };

    const filteredProjects = projects.filter(p => {
        const matchesStatus = filterStatus === 'all' || p.status === filterStatus;
        const normalizedSearch = searchQuery.toLowerCase();
        const matchesSearch = p.name.toLowerCase().includes(normalizedSearch) ||
            p.description.toLowerCase().includes(normalizedSearch) ||
            normalizeProjectTags(p.tags).some((tag) => formatTagLabel(tag).toLowerCase().includes(normalizedSearch));
        return matchesStatus && matchesSearch;
    });

    const sortedProjects = [...filteredProjects].sort((a, b) => {
        switch (sortBy) {
            case 'name':
                return a.name.localeCompare(b.name);
            case 'status':
                return (PROJECT_STATUS_ORDER[a.status] - PROJECT_STATUS_ORDER[b.status]) || a.name.localeCompare(b.name);
            case 'team':
                return (buildProjectTeamMembers(b).length - buildProjectTeamMembers(a).length) || a.name.localeCompare(b.name);
            case 'updated':
            default:
                return new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime();
        }
    });

    const renderProjectCard = (project: Project) => (
        <ProjectCard
            key={project.id}
            project={project}
            isAdmin={canManageOperations}
            onOpen={() => navigate(`/projects/${project.id}`)}
            onEdit={() => openEditModal(project)}
            onDelete={() => handleDeleteProject(project.id)}
        />
    );

    const renderCompactCard = (project: Project) => (
        <ProjectCompactCard
            key={project.id}
            project={project}
            isAdmin={canManageOperations}
            onOpen={() => navigate(`/projects/${project.id}`)}
            onEdit={() => openEditModal(project)}
            onDelete={() => handleDeleteProject(project.id)}
        />
    );

    const renderProjectRow = (project: Project) => (
        <ProjectListRow
            key={project.id}
            project={project}
            isAdmin={canManageOperations}
            onOpen={() => navigate(`/projects/${project.id}`)}
            onEdit={() => openEditModal(project)}
            onDelete={() => handleDeleteProject(project.id)}
        />
    );

    const selectedRoleTags = getRoleTags(projectForm.tags);
    const existingNonRoleTags = getNonRoleTags(projectForm.tags);

    return (
        <div className="page-wrapper">
            <Navbar />
            <main id="main-content" className="main-content">
                <div className="container">
                    <div className="flex-between" style={{ marginBottom: '0.5rem' }}>
                        <div>
                            <h1 style={{ fontSize: '1.75rem', fontWeight: 700, margin: '0 0 0.25rem 0', color: 'var(--color-text-primary)', letterSpacing: '-0.02em' }}>Our Projects</h1>
                            <p style={{ color: 'var(--color-text-muted)', margin: 0, fontSize: '0.9rem' }}>Explore the initiatives our team is working on to make a difference.</p>
                        </div>
                        {canCreateProjects && (
                            <Button onClick={openCreateModal}>
                                <Plus size={18} style={{ marginRight: '0.5rem' }} />
                                New Project
                            </Button>
                        )}
                    </div>
                    
                    <GuidancePanel
                        title="Help & Guidelines"
                        description="This page helps volunteers find the right place to contribute before they open an individual board."
                        items={[
                            'Use search and status filters first when you know the type of project or stage you want to help with.',
                            'Open a board to request access, see work items, and understand who is already on the team.',
                            'Create a new project only when the work needs its own board, members, and request flow instead of fitting inside an existing project.',
                            'Tags help people scan which audiences, roles, or themes a project is meant for.',
                        ]}
                        icon={<Filter size={16} />}
                        tone="slate"
                        style={{ marginBottom: '0.5rem' }}
                    />

                    {successMessage && (
                        <div
                            role="status"
                            style={{
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                gap: '1rem',
                                marginBottom: '0.5rem',
                                padding: '0.9rem 1rem',
                                borderRadius: '0.9rem',
                                background: '#f0fdf4',
                                border: '1px solid #bbf7d0',
                                color: '#166534',
                                boxShadow: '0 6px 18px rgba(34, 197, 94, 0.08)',
                            }}
                        >
                            <span style={{ fontWeight: 700, fontSize: '0.95rem' }}>{successMessage}</span>
                            <button
                                type="button"
                                onClick={() => setSuccessMessage('')}
                                aria-label="Dismiss success message"
                                style={{
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    border: 'none',
                                    background: 'transparent',
                                    color: '#15803d',
                                    cursor: 'pointer',
                                    padding: '0.15rem',
                                    borderRadius: '999px',
                                }}
                            >
                                <X size={18} />
                            </button>
                        </div>
                    )}

                    {/* Filters */}
                    <div className="card" style={{ display: 'flex', gap: '1rem', alignItems: 'center', marginBottom: '1rem', padding: '0.5rem 1rem', flexWrap: 'wrap' }}>
                        <div style={{ position: 'relative', flex: 1, minWidth: '250px' }}>
                            <Search style={{ position: 'absolute', left: '0.75rem', top: '50%', transform: 'translateY(-50%)', color: 'var(--color-text-muted)' }} size={18} />
                            <input
                                type="text"
                                placeholder="Search projects..."
                                style={{ width: '100%', padding: '0.35rem 1rem 0.35rem 2.2rem', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', outline: 'none', fontSize: '0.85rem' }}
                                value={searchQuery}
                                onChange={(e) => setSearchQuery(e.target.value)}
                            />
                        </div>
                        <div style={{ display: 'flex', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', overflow: 'hidden', flexShrink: 0 }}>
                            {([
                                { mode: 'grid' as const, label: 'Grid view', icon: <LayoutGrid size={16} /> },
                                { mode: 'compact' as const, label: 'Compact grid', icon: <Grid2x2 size={16} /> },
                                { mode: 'list' as const, label: 'List view', icon: <List size={16} /> },
                            ]).map(({ mode, label, icon }) => (
                                <button
                                    key={mode}
                                    type="button"
                                    onClick={() => changeViewMode(mode)}
                                    title={label}
                                    aria-label={label}
                                    aria-pressed={viewMode === mode}
                                    style={{ padding: '0.4rem 0.6rem', background: viewMode === mode ? 'var(--color-dark-bg)' : 'transparent', color: viewMode === mode ? 'var(--color-primary-gold)' : 'var(--color-text-secondary)', border: 'none', cursor: 'pointer', display: 'flex', alignItems: 'center' }}
                                >
                                    {icon}
                                </button>
                            ))}
                        </div>
                        <select
                            value={sortBy}
                            onChange={(e) => changeSortBy(e.target.value as ProjectSortKey)}
                            aria-label="Sort projects"
                            title="Sort projects"
                            style={{ padding: '0.4rem 0.6rem', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', fontSize: '0.8rem', background: 'white', cursor: 'pointer', color: 'var(--color-text-secondary)', flexShrink: 0 }}
                        >
                            {PROJECT_SORT_OPTIONS.map((option) => (
                                <option key={option.value} value={option.value}>Sort: {option.label}</option>
                            ))}
                        </select>
                        {viewMode === 'list' && (
                            <button
                                type="button"
                                onClick={toggleGroupByStatus}
                                aria-pressed={groupByStatus}
                                title="Group by status"
                                style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', padding: '0.4rem 0.7rem', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', fontSize: '0.8rem', fontWeight: 600, cursor: 'pointer', flexShrink: 0, background: groupByStatus ? 'var(--color-dark-bg)' : 'white', color: groupByStatus ? 'var(--color-primary-gold)' : 'var(--color-text-secondary)' }}
                            >
                                <Layers size={15} /> Group
                            </button>
                        )}
                        <div className="filter-scroll-container" style={{ display: 'flex', gap: '0.5rem', flexWrap: 'nowrap', overflowX: 'auto', WebkitOverflowScrolling: 'touch', paddingBottom: '0.25rem', width: '100%' }}>
                            {['all', 'active', 'completed', 'on_hold', 'planned'].map(status => (
                                <button
                                    key={status}
                                    onClick={() => setFilterStatus(status)}
                                    style={{
                                        padding: '0.25rem 0.65rem',
                                        borderRadius: '999px',
                                        fontSize: '0.75rem',
                                        fontWeight: 600,
                                        border: 'none',
                                        cursor: 'pointer',
                                        transition: 'all 0.2s',
                                        whiteSpace: 'nowrap',
                                        backgroundColor: filterStatus === status ? 'var(--color-dark-bg)' : 'transparent',
                                        color: filterStatus === status ? 'var(--color-primary-gold)' : 'var(--color-text-secondary)',
                                        boxShadow: filterStatus === status ? 'var(--shadow-sm)' : 'none',
                                    }}
                                >
                                    {status.charAt(0).toUpperCase() + status.slice(1).replace('_', ' ')}
                                </button>
                            ))}
                        </div>
                    </div>

                    {isLoading ? (
                        <div className="flex justify-center py-20" style={{ display: 'flex', justifyContent: 'center', padding: '5rem 0' }}>
                            <LoadingSpinner size={40} />
                        </div>
                    ) : sortedProjects.length > 0 ? (
                        viewMode === 'grid' ? (
                            <div className="projects-grid">
                                {sortedProjects.map(renderProjectCard)}
                            </div>
                        ) : viewMode === 'compact' ? (
                            <div className="projects-grid">
                                {sortedProjects.map(renderCompactCard)}
                            </div>
                        ) : groupByStatus ? (
                            <div>
                                {PROJECT_STATUS_GROUPS.map((group) => {
                                    const groupProjects = sortedProjects.filter((p) => p.status === group.value);
                                    if (groupProjects.length === 0) return null;
                                    const collapsed = collapsedGroups.has(group.value);
                                    return (
                                        <div key={group.value} className="project-group">
                                            <div
                                                className="project-group-header"
                                                role="button"
                                                tabIndex={0}
                                                aria-expanded={!collapsed}
                                                onClick={() => toggleGroupCollapsed(group.value)}
                                                onKeyDown={(event) => {
                                                    if (event.key === 'Enter' || event.key === ' ') {
                                                        event.preventDefault();
                                                        toggleGroupCollapsed(group.value);
                                                    }
                                                }}
                                            >
                                                {collapsed ? <ChevronRight size={16} /> : <ChevronDown size={16} />}
                                                <span className="project-group-title">{group.label}</span>
                                                <span className="project-group-count">{groupProjects.length}</span>
                                            </div>
                                            {!collapsed && (
                                                <div className="projects-list">
                                                    {groupProjects.map(renderProjectRow)}
                                                </div>
                                            )}
                                        </div>
                                    );
                                })}
                            </div>
                        ) : (
                            <div className="projects-list">
                                {sortedProjects.map(renderProjectRow)}
                            </div>
                        )
                    ) : (
                        <EmptyState
                            icon={<Filter size={48} />}
                            title="No projects found"
                            description="Try adjusting your search or filters."
                        />
                    )}
                </div>
            </main>
            <Footer />

            {/* Create Project Modal - (Keep existing modal code essentially same but check if it uses broken tailwind) */}
            {/* The modal uses style={{...}} mostly, so it should be fine. */}
            {/* I will only replace the ProjectCard component below. */}

            {showCreateModal && (
                <div style={{
                    position: 'fixed',
                    top: 0,
                    left: 0,
                    right: 0,
                    bottom: 0,
                    backgroundColor: 'rgba(0, 0, 0, 0.5)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    zIndex: 1000,
                    padding: '1rem'
                }}>
                    <div style={{
                        backgroundColor: 'white',
                        borderRadius: '0.5rem',
                        padding: '1.5rem',
                        width: '100%',
                        maxWidth: '28rem',
                        maxHeight: '90vh',
                        overflowY: 'auto',
                        boxShadow: '0 20px 25px -5px rgba(0, 0, 0, 0.1), 0 10px 10px -5px rgba(0, 0, 0, 0.04)'
                    }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem' }}>
                            <h2 style={{ fontSize: '1.25rem', fontWeight: 700 }}>{editingProject ? 'Edit Project' : 'Create New Project'}</h2>
                            <button onClick={closeModal} style={{ color: '#9ca3af', cursor: 'pointer', border: 'none', background: 'none' }}>
                                <X size={24} />
                            </button>
                        </div>
                        <form onSubmit={handleSaveProject}>
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                                {/* Image Upload */}
                                <div style={{ marginBottom: '0.5rem' }}>
                                    <label style={{ display: 'block', fontSize: '0.875rem', fontWeight: 500, color: '#374151', marginBottom: '0.5rem' }}>Project Banner</label>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: '1rem' }}>
                                        {projectForm.banner_image ? (
                                            <div style={{ position: 'relative', width: '6rem', height: '4rem', borderRadius: '0.375rem', overflow: 'hidden', border: '1px solid #e5e7eb' }}>
                                                <img src={projectForm.banner_image} alt="Banner" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                                                <button
                                                    type="button"
                                                    onClick={() => setProjectForm({ ...projectForm, banner_image: undefined })}
                                                    style={{ position: 'absolute', top: 0, right: 0, background: 'rgba(0,0,0,0.5)', color: 'white', border: 'none', cursor: 'pointer', padding: '0.125rem' }}
                                                >
                                                    <X size={12} />
                                                </button>
                                            </div>
                                        ) : (
                                            <div style={{ width: '6rem', height: '4rem', borderRadius: '0.375rem', backgroundColor: '#f3f4f6', display: 'flex', alignItems: 'center', justifyContent: 'center', border: '1px dashed #d1d5db' }}>
                                                <ImageIcon size={20} className="text-gray-400" />
                                            </div>
                                        )}

                                        <div style={{ flex: 1 }}>
                                            <input
                                                type="file"
                                                accept="image/*"
                                                id="banner-upload"
                                                style={{ display: 'none' }}
                                                onChange={handleImageUpload}
                                                disabled={isUploading}
                                            />
                                            <label
                                                htmlFor="banner-upload"
                                                style={{
                                                    display: 'inline-flex',
                                                    alignItems: 'center',
                                                    gap: '0.5rem',
                                                    padding: '0.5rem 1rem',
                                                    backgroundColor: 'white',
                                                    border: '1px solid #d1d5db',
                                                    borderRadius: '0.375rem',
                                                    fontSize: '0.875rem',
                                                    fontWeight: 500,
                                                    color: '#374151',
                                                    cursor: isUploading ? 'not-allowed' : 'pointer',
                                                    opacity: isUploading ? 0.7 : 1
                                                }}
                                            >
                                                {isUploading ? <LoadingSpinner size={16} /> : <Upload size={16} />}
                                                <span style={{ marginLeft: '0.5rem' }}>{isUploading ? 'Uploading...' : 'Upload Image'}</span>
                                            </label>
                                            <p style={{ fontSize: '0.75rem', color: '#6b7280', marginTop: '0.25rem' }}>JPG, PNG up to 5MB</p>
                                        </div>
                                    </div>
                                </div>

                                <Input
                                    label="Project Name"
                                    value={projectForm.name || ''}
                                    onChange={(e) => setProjectForm({ ...projectForm, name: e.target.value })}
                                    required
                                />

                                <div>
                                    <label style={{ display: 'block', fontSize: '0.875rem', fontWeight: 500, color: '#374151', marginBottom: '0.25rem' }}>Role Tags</label>
                                    <p style={{ fontSize: '0.75rem', color: '#6b7280', margin: '0 0 0.75rem 0' }}>
                                        Choose which role labels should appear on the project. These tags are visible on the project card and board.
                                    </p>
                                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem' }}>
                                        {ROLE_TAG_OPTIONS.map((option) => {
                                            const isSelected = selectedRoleTags.includes(option.value);

                                            return (
                                                <button
                                                    key={option.value}
                                                    type="button"
                                                    onClick={() => toggleRoleTag(option.value)}
                                                    style={{
                                                        border: isSelected ? '1px solid #8b1538' : '1px solid #d1d5db',
                                                        backgroundColor: isSelected ? '#fff1f2' : '#ffffff',
                                                        color: isSelected ? '#8b1538' : '#374151',
                                                        borderRadius: '999px',
                                                        padding: '0.5rem 0.85rem',
                                                        fontSize: '0.85rem',
                                                        fontWeight: 600,
                                                        cursor: 'pointer',
                                                        display: 'inline-flex',
                                                        alignItems: 'center',
                                                        gap: '0.35rem'
                                                    }}
                                                    aria-pressed={isSelected}
                                                    title={option.description}
                                                >
                                                    <span>{option.label}</span>
                                                    {isSelected && <span>• selected</span>}
                                                </button>
                                            );
                                        })}
                                    </div>
                                    {existingNonRoleTags.length > 0 && (
                                        <p style={{ fontSize: '0.75rem', color: '#6b7280', margin: '0.75rem 0 0 0' }}>
                                            Keeping existing tags: {existingNonRoleTags.join(', ')}
                                        </p>
                                    )}
                                </div>

                                {editingProject && (
                                    <div>
                                        <label style={{ display: 'block', fontSize: '0.875rem', fontWeight: 500, color: '#374151', marginBottom: '0.25rem' }}>Status</label>
                                        <select
                                            style={{
                                                width: '100%',
                                                padding: '0.5rem 0.75rem',
                                                border: '1px solid #d1d5db',
                                                borderRadius: '0.375rem',
                                                outline: 'none'
                                            }}
                                            value={projectForm.status}
                                            onChange={(e) => setProjectForm({ ...projectForm, status: e.target.value as ProjectCreate['status'] })}
                                        >
                                            <option value="planned">Planned</option>
                                            <option value="active">Active</option>
                                            <option value="on_hold">On Hold</option>
                                            <option value="completed">Completed</option>
                                        </select>
                                    </div>
                                )}

                                {canManageOperations ? (
                                    <>
                                        {/* Project Lead */}
                                        <div>
                                            <label style={{ display: 'block', fontSize: '0.875rem', fontWeight: 500, color: '#374151', marginBottom: '0.25rem' }}>Project Lead</label>
                                            <select
                                                style={{
                                                    width: '100%',
                                                    padding: '0.5rem 0.75rem',
                                                    border: '1px solid #d1d5db',
                                                    borderRadius: '0.375rem',
                                                    outline: 'none'
                                                }}
                                                value={projectForm.lead_id || ''}
                                                onChange={(e) => setProjectForm({ ...projectForm, lead_id: e.target.value || undefined })}
                                            >
                                                <option value="">Select a lead...</option>
                                                {assignableUsers.map(user => (
                                                    <option key={user.id} value={user.id}>
                                                        {user.name} ({formatTagLabel(user.role || 'volunteer')}{user.invited_only ? ' - Pending login' : ''})
                                                    </option>
                                                ))}
                                            </select>
                                            <p style={{ fontSize: '0.75rem', color: '#6b7280', margin: '0.35rem 0 0' }}>
                                                Invited teammates appear here right away and are marked until they complete their first login.
                                            </p>
                                        </div>

                                        {/* Team Members */}
                                        <div>
                                            <label style={{ display: 'block', fontSize: '0.875rem', fontWeight: 500, color: '#374151', marginBottom: '0.25rem' }}>Team Members</label>
                                            <div style={{
                                                maxHeight: '150px',
                                                overflowY: 'auto',
                                                border: '1px solid #d1d5db',
                                                borderRadius: '0.375rem',
                                                padding: '0.5rem',
                                                backgroundColor: '#f9fafb'
                                            }}>
                                                {assignableUsers.length > 0 ? assignableUsers.map(user => (
                                                    <div key={user.id} style={{ display: 'flex', alignItems: 'center', marginBottom: '0.5rem' }}>
                                                        <input
                                                            type="checkbox"
                                                            id={`member-${user.id}`}
                                                            checked={(projectForm.member_ids || []).includes(user.id)}
                                                            onChange={(e) => {
                                                                const currentMembers = projectForm.member_ids || [];
                                                                const newMembers = e.target.checked
                                                                    ? [...currentMembers, user.id]
                                                                    : currentMembers.filter(id => id !== user.id);
                                                                setProjectForm({ ...projectForm, member_ids: newMembers });
                                                            }}
                                                            style={{ marginRight: '0.5rem', width: '16px', height: '16px' }}
                                                        />
                                                        <label htmlFor={`member-${user.id}`} style={{ fontSize: '0.875rem', cursor: 'pointer' }}>
                                                            {user.name}{' '}
                                                            <span style={{ color: '#8b1538', fontSize: '0.75rem', fontWeight: 600 }}>
                                                                {formatTagLabel(user.role || 'volunteer')}
                                                            </span>{' '}
                                                            {user.invited_only && (
                                                                <span style={{ color: '#b45309', fontSize: '0.75rem', fontWeight: 600 }}>
                                                                    Pending login
                                                                </span>
                                                            )}{' '}
                                                            <span style={{ color: '#6b7280', fontSize: '0.75rem' }}>({user.email})</span>
                                                        </label>
                                                    </div>
                                                )) : (
                                                    <div style={{ color: '#6b7280', fontSize: '0.875rem', fontStyle: 'italic' }}>No users found</div>
                                                )}
                                            </div>
                                        </div>
                                    </>
                                ) : (
                                    <div style={{ padding: '0.9rem 1rem', borderRadius: '0.75rem', backgroundColor: '#f8fafc', border: '1px solid #cbd5e1', color: '#475569', fontSize: '0.9rem', lineHeight: 1.5 }}>
                                        You’ll be added as the project lead automatically when this project is created. Teammates can request access from the project board, and you can review those requests there.
                                    </div>
                                )}


                                <Textarea
                                    label="Description"
                                    value={projectForm.description || ''}
                                    onChange={(e) => setProjectForm({ ...projectForm, description: e.target.value })}
                                    required
                                    rows={4}
                                />
                                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.75rem', marginTop: '1.5rem' }}>
                                    <Button type="button" variant="ghost" onClick={closeModal}>Cancel</Button>
                                    <Button type="submit" isLoading={isSaving}>
                                        {editingProject ? 'Save Changes' : 'Create Project'}
                                    </Button>
                                </div>
                            </div>
                        </form>
                    </div>
                </div>
            )}
        </div>
    );
}

interface ProjectCardProps {
    project: Project;
    isAdmin: boolean;
    onOpen: () => void;
    onEdit: () => void;
    onDelete: () => void;
}

function getProjectUserDisplayName(user: ProjectUserSummary) {
    if (user.invited_only) return user.email;
    return user.name || user.email;
}

function getProjectUserInitials(user: ProjectUserSummary) {
    return getProjectUserDisplayName(user)
        .split(/[\s@._-]+/)
        .filter(Boolean)
        .slice(0, 2)
        .map((part) => part.charAt(0).toUpperCase())
        .join('') || 'U';
}

function ProjectCard({ project, isAdmin, onOpen, onEdit, onDelete }: ProjectCardProps) {
    const projectTags = normalizeProjectTags(project.tags);
    const teamMembers = buildProjectTeamMembers(project);

    return (
        <div
            className="project-card"
            role="button"
            tabIndex={0}
            onClick={onOpen}
            onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    onOpen();
                }
            }}
            style={{ cursor: 'pointer' }}
        >
            <div className="project-header">
                {project.banner_image ? (
                    <img src={project.banner_image} alt={project.name} className="project-image" />
                ) : (
                    <div className="project-placeholder">
                        <Logo size={60} style={{ opacity: 0.5, filter: 'grayscale(100%)' }} />
                    </div>
                )}

                <div className="project-status">
                    <StatusBadge status={project.status} />
                </div>

                {isAdmin && (
                    <div className="project-actions">
                        <button
                            onClick={(e) => { e.stopPropagation(); onEdit(); }}
                            className="action-btn"
                            title="Edit Project"
                        >
                            <Edit2 size={16} />
                        </button>
                        <button
                            onClick={(e) => { e.stopPropagation(); onDelete(); }}
                            className="action-btn delete"
                            title="Delete Project"
                        >
                            <Trash2 size={16} />
                        </button>
                    </div>
                )}
            </div>

            <div className="project-body">
                <h3 className="project-title">{project.name}</h3>
                <p className="project-description">{project.description}</p>

                {projectTags.length > 0 && (
                    <div style={{ marginBottom: '1rem' }}>
                        <div style={{ fontSize: '0.72rem', fontWeight: 700, letterSpacing: '0.08em', textTransform: 'uppercase', color: '#64748b', marginBottom: '0.45rem' }}>
                            Tags
                        </div>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.25rem' }}>
                            {projectTags.map((tag) => (
                                <ProjectTagChip key={tag} tag={tag} />
                            ))}
                        </div>
                    </div>
                )}

                <div className="project-footer" style={{ marginTop: 'auto', paddingTop: '1rem', borderTop: '1px solid #f1f5f9', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                    <div className="avatar-stack">
                        {teamMembers.length > 0 ? (
                            teamMembers.slice(0, 5).map((member) => (
                                <div key={member.id} className="avatar-stack-item">
                                    <UserAvatar user={member} isLead={project.lead?.id === member.id} />
                                </div>
                            ))
                        ) : (
                            <span style={{ fontSize: '0.8rem', color: '#94a3b8', fontStyle: 'italic' }}>No team assigned</span>
                        )}
                        {teamMembers.length > 5 && (
                            <div
                                className="avatar-more"
                                title={teamMembers.slice(5).map(getProjectUserDisplayName).join(', ')}
                            >
                                +{teamMembers.length - 5}
                            </div>
                        )}
                    </div>

                    <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={(event) => {
                            event.stopPropagation();
                            onOpen();
                        }}
                    >
                        Open Board
                    </Button>
                </div>
            </div>
        </div>
    );
}

function ProjectListRow({ project, isAdmin, onOpen, onEdit, onDelete }: ProjectCardProps) {
    const projectTags = normalizeProjectTags(project.tags);
    const teamMembers = buildProjectTeamMembers(project);

    return (
        <div
            className="project-list-row"
            role="button"
            tabIndex={0}
            onClick={onOpen}
            onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    onOpen();
                }
            }}
        >
            <div className="project-list-thumb">
                {project.banner_image ? (
                    <img src={project.banner_image} alt="" />
                ) : (
                    <Logo size={24} style={{ opacity: 0.45, filter: 'grayscale(100%)' }} />
                )}
            </div>

            <div className="project-list-main">
                <div className="project-list-titlerow">
                    <h3 className="project-list-title">{project.name}</h3>
                    <StatusBadge status={project.status} />
                    {projectTags.slice(0, 3).map((tag) => (
                        <ProjectTagChip key={tag} tag={tag} />
                    ))}
                </div>
                {project.description && <p className="project-list-desc">{project.description}</p>}
            </div>

            <div className="project-list-meta">
                <div className="avatar-stack hidden-mobile">
                    {teamMembers.slice(0, 4).map((member) => (
                        <div key={member.id} className="avatar-stack-item">
                            <UserAvatar user={member} isLead={project.lead?.id === member.id} />
                        </div>
                    ))}
                    {teamMembers.length > 4 && (
                        <div className="avatar-more" title={teamMembers.slice(4).map(getProjectUserDisplayName).join(', ')}>
                            +{teamMembers.length - 4}
                        </div>
                    )}
                </div>

                {isAdmin && (
                    <div className="project-list-actions">
                        <button onClick={(e) => { e.stopPropagation(); onEdit(); }} className="action-btn" title="Edit Project">
                            <Edit2 size={15} />
                        </button>
                        <button onClick={(e) => { e.stopPropagation(); onDelete(); }} className="action-btn delete" title="Delete Project">
                            <Trash2 size={15} />
                        </button>
                    </div>
                )}

                <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={(event) => { event.stopPropagation(); onOpen(); }}
                >
                    Open <ArrowRight size={15} style={{ marginLeft: '0.25rem' }} />
                </Button>
            </div>
        </div>
    );
}

function ProjectCompactCard({ project, isAdmin, onOpen, onEdit, onDelete }: ProjectCardProps) {
    const projectTags = normalizeProjectTags(project.tags);
    const teamMembers = buildProjectTeamMembers(project);

    return (
        <div
            className="project-card compact"
            role="button"
            tabIndex={0}
            onClick={onOpen}
            onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    onOpen();
                }
            }}
            style={{ cursor: 'pointer' }}
        >
            <div className="project-compact-top">
                <h3 className="project-compact-title">{project.name}</h3>
                <StatusBadge status={project.status} />
                {isAdmin && (
                    <div className="project-list-actions">
                        <button onClick={(e) => { e.stopPropagation(); onEdit(); }} className="action-btn" title="Edit Project"><Edit2 size={14} /></button>
                        <button onClick={(e) => { e.stopPropagation(); onDelete(); }} className="action-btn delete" title="Delete Project"><Trash2 size={14} /></button>
                    </div>
                )}
            </div>

            {project.description && <p className="project-description">{project.description}</p>}

            {projectTags.length > 0 && (
                <div className="project-compact-tags">
                    {projectTags.slice(0, 4).map((tag) => (<ProjectTagChip key={tag} tag={tag} />))}
                </div>
            )}

            <div className="project-compact-foot">
                <div className="avatar-stack">
                    {teamMembers.length > 0 ? (
                        teamMembers.slice(0, 5).map((member) => (
                            <div key={member.id} className="avatar-stack-item">
                                <UserAvatar user={member} isLead={project.lead?.id === member.id} />
                            </div>
                        ))
                    ) : (
                        <span style={{ fontSize: '0.78rem', color: '#94a3b8', fontStyle: 'italic' }}>No team</span>
                    )}
                    {teamMembers.length > 5 && (
                        <div className="avatar-more" title={teamMembers.slice(5).map(getProjectUserDisplayName).join(', ')}>+{teamMembers.length - 5}</div>
                    )}
                </div>
                <Button type="button" variant="ghost" size="sm" onClick={(event) => { event.stopPropagation(); onOpen(); }}>Open</Button>
            </div>
        </div>
    );
}

function ProjectTagChip({ tag }: { tag: string }) {
    const normalizedTag = tag.toLowerCase();
    const isRoleBasedTag = isRoleTag(normalizedTag);

    const style = isRoleBasedTag
        ? {
            backgroundColor: '#fff1f2',
            color: '#8b1538',
            border: '1px solid #fecdd3',
        }
        : {
            backgroundColor: '#f8fafc',
            color: '#334155',
            border: '1px solid #cbd5e1',
        };

    return (
        <span
            className="badge"
            style={{
                ...style,
                borderRadius: '999px',
                fontWeight: 600,
                fontSize: '0.78rem',
                padding: '0.3rem 0.65rem'
            }}
        >
            {formatTagLabel(tag)}
        </span>
    );
}

function StatusBadge({ status }: { status: string }) {
    // Note: Reusing Tailwind classes for Badge for now since they might be supported or I need to fix them too.
    // Actually common color util classes like bg-green-100 are likely NOT in index.css.
    // I should convert this to inline styles or custom classes.

    const colors: Record<string, { bg: string, text: string, border: string }> = {
        active: { bg: '#d1fae5', text: '#065f46', border: '#a7f3d0' },
        completed: { bg: '#dbeafe', text: '#1e40af', border: '#bfdbfe' },
        on_hold: { bg: '#fef3c7', text: '#92400e', border: '#fde68a' },
        planned: { bg: '#f3f4f6', text: '#1f2937', border: '#e5e7eb' },
    };

    const style = colors[status] || colors.planned;
    const label = status.split('_').map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');

    return (
        <span
            className="badge"
            style={{
                backgroundColor: style.bg,
                color: style.text,
                borderColor: style.border,
                borderWidth: '1px',
                borderStyle: 'solid'
            }}
        >
            {label}
        </span>
    );
}

function UserAvatar({ user, isLead = false }: { user: ProjectUserSummary; isLead?: boolean }) {
    const [showTooltip, setShowTooltip] = useState(false);
    const [imageFailed, setImageFailed] = useState(false);
    const displayName = getProjectUserDisplayName(user);
    const initials = getProjectUserInitials(user);
    const shouldShowImage = Boolean(user.picture) && !imageFailed;
    const membershipLabel = isLead ? 'Project Lead' : 'Project Member';
    const accountRoleLabel = formatTagLabel(user.role || 'volunteer');

    return (
        <div
            style={{ position: 'relative', width: '2rem', height: '2rem' }}
            title={`${membershipLabel}: ${displayName}`}
            aria-label={`${membershipLabel}: ${displayName}`}
            onMouseEnter={() => setShowTooltip(true)}
            onMouseLeave={() => setShowTooltip(false)}
        >
            {shouldShowImage ? (
                <img
                    src={user.picture}
                    alt=""
                    referrerPolicy="no-referrer"
                    onError={() => setImageFailed(true)}
                    style={{
                        display: 'block',
                        width: '2rem',
                        height: '2rem',
                        borderRadius: '50%',
                        objectFit: 'cover',
                        cursor: 'pointer',
                        backgroundColor: '#f3f4f6'
                    }}
                />
            ) : (
                <div style={{
                    width: '2rem',
                    height: '2rem',
                    borderRadius: '50%',
                    backgroundColor: '#e5e7eb',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    fontSize: '0.72rem',
                    fontWeight: 700,
                    color: '#4b5563',
                    cursor: 'pointer',
                    border: '1px solid #d1d5db'
                }}>
                    {initials}
                </div>
            )}

            {/* Hover Card */}
            {showTooltip && (
                <div style={{
                    position: 'absolute',
                    bottom: '100%',
                    left: '50%',
                    transform: 'translateX(-50%)',
                    marginBottom: '0.5rem',
                    width: '16rem',
                    backgroundColor: 'white',
                    borderRadius: '0.5rem',
                    boxShadow: '0 20px 25px -5px rgba(0, 0, 0, 0.1), 0 10px 10px -5px rgba(0, 0, 0, 0.04)',
                    border: '1px solid #e5e7eb',
                    padding: '1rem',
                    zIndex: 50
                }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', marginBottom: '0.75rem' }}>
                        <div style={{ width: '3rem', height: '3rem', borderRadius: '50%', overflow: 'hidden', backgroundColor: '#f3f4f6' }}>
                            {shouldShowImage ? (
                                <img
                                    src={user.picture}
                                    alt=""
                                    referrerPolicy="no-referrer"
                                    onError={() => setImageFailed(true)}
                                    style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
                                />
                            ) : (
                                <div style={{ width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '1rem', fontWeight: 700, color: '#6b7280' }}>
                                    {initials}
                                </div>
                            )}
                        </div>
                        <div>
                            <h4 style={{ fontWeight: 700, color: '#111827' }}>{displayName}</h4>
                            <p style={{ fontSize: '0.75rem', color: '#6b7280' }}>
                                {membershipLabel}
                                {accountRoleLabel ? ` - ${accountRoleLabel} account` : ''}
                            </p>
                        </div>
                    </div>

                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontSize: '0.875rem', color: '#4b5563' }}>
                            <Mail size={14} />
                            <a href={`mailto:${user.email}`} style={{ textDecoration: 'none', color: 'inherit' }}>{user.email}</a>
                        </div>
                        {user.team && (
                            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontSize: '0.875rem', color: '#4b5563' }}>
                                <Users size={14} />
                                <span>{user.team}</span>
                            </div>
                        )}
                        {user.invited_only && (
                            <div style={{ fontSize: '0.8rem', color: '#b45309', fontWeight: 600 }}>
                                Pending login
                            </div>
                        )}

                        <a
                            href={`mailto:${user.email}`}
                            style={{
                                display: 'block',
                                marginTop: '0.75rem',
                                width: '100%',
                                textAlign: 'center',
                                backgroundColor: '#111827',
                                color: 'white',
                                padding: '0.375rem 0',
                                borderRadius: '0.25rem',
                                fontSize: '0.875rem',
                                fontWeight: 500,
                                textDecoration: 'none'
                            }}
                        >
                            Contact
                        </a>
                    </div>
                </div>
            )}
        </div>
    );
}
