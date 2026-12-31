import type express from 'express';
import type { db as dbInstance } from '../database.js';
import type { CourseModule } from '../../src/types/index.js';
import { getErrorMessage } from '../utils/errors.js';

export interface CoursesRouteDeps {
  db: typeof dbInstance;
}

export function registerCoursesRoutes(app: express.Express, { db }: CoursesRouteDeps): void {
  // ---------------- COURSES ----------------
  app.get('/api/courses', (_req, res) => {
    res.json(db.getCourses() || []);
  });

  app.get('/api/courses/:id', (req, res) => {
    const course = db.getCourseById(req.params.id);
    if (!course) return res.status(404).json({ error: 'Curso não encontrado' });
    res.json(course);
  });

  app.post('/api/courses', (req, res) => {
    const course = db.saveCourse(req.body);
    res.status(201).json(course);
  });

  app.post('/api/courses/from-folder', (req, res) => {
    const { folderId, title, description, category, coverImage } = req.body;
    if (!folderId) return res.status(400).json({ error: 'ID da pasta é obrigatório' });

    const rootFolder = db.getAllFolders().find(f => f.id === folderId);
    const allSubfolders = db.getAllFolders()
      .filter(f => f.parentId === folderId && !f.isTrash)
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
    const allFiles = db.getAllFiles().filter(f => !f.isTrash);

    let modules: CourseModule[] = [];

    if (allSubfolders.length > 0) {
      // Each subfolder is a module
      modules = allSubfolders.map((sub, idx) => {
        const subFiles = allFiles
          .filter(f => f.parentId === sub.id && f.type === 'video')
          .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
        const lessons = subFiles.map((file, lIdx) => ({
          id: 'lesson-' + Date.now() + '-' + idx + '-' + lIdx,
          title: file.name.replace(/\.[^/.]+$/, ""),
          duration: '15:00',
          fileId: file.id,
          order: lIdx + 1,
          isCompleted: false,
          timestamps: file.timestamps || [],
          subtitles: file.subtitles || []
        }));
        return {
          id: 'mod-' + Date.now() + '-' + idx,
          title: sub.name,
          order: idx + 1,
          lessons
        };
      });
    } else {
      // Direct videos in the selected folder — sorted by name (natural order)
      const rootVideos = allFiles
        .filter(f => f.parentId === folderId && f.type === 'video')
        .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
      modules = [
        {
          id: 'mod-' + Date.now() + '-1',
          title: rootFolder ? rootFolder.name : 'Módulo 1: Aulas',
          order: 1,
          lessons: rootVideos.map((file, lIdx) => ({
            id: 'lesson-' + Date.now() + '-1-' + lIdx,
            title: file.name.replace(/\.[^/.]+$/, ""),
            duration: '15:00',
            fileId: file.id,
            order: lIdx + 1,
            isCompleted: false,
            timestamps: file.timestamps || [],
            subtitles: file.subtitles || []
          }))
        }
      ];
    }

    const newCourse = db.saveCourse({
      id: 'course-' + Date.now(),
      title: title || (rootFolder ? rootFolder.name : 'Novo Curso'),
      description: description || (rootFolder?.description || 'Curso criado a partir da pasta ' + (rootFolder?.name || '')),
      category: category || 'Geral',
      folderId,
      coverImage: coverImage || 'https://images.unsplash.com/photo-1516321318423-f06f85e504b3?w=800&auto=format&fit=crop&q=60',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      modules
    });

    res.status(201).json(newCourse);
  });

  app.post('/api/courses/sync-root', (_req, res) => {
    try {
      const result = db.syncCoursesFromRootFolder();
      res.json(result);
    } catch (e: unknown) {
      console.error('Error syncing courses from root folder:', e);
      res.status(500).json({ error: getErrorMessage(e, 'Erro ao sincronizar cursos e treinamentos') });
    }
  });

  app.put('/api/courses/:id', (req, res) => {
    const course = db.saveCourse({ ...req.body, id: req.params.id });
    res.json(course);
  });

  app.delete('/api/courses/:id', (req, res) => {
    db.deleteCourse(req.params.id);
    res.json({ success: true });
  });
}
