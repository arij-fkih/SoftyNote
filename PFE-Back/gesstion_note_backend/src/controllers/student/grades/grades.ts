import { Response } from 'express';
import { InternalErrorResponse, SuccessResponse } from '@core/ApiResponse';
import expressAsyncHandler from 'express-async-handler';
import Teaching, { ITeaching, TeachingType } from '@database/models/Teaching';
import { AuthRequest } from '@auth/authentication';
import { NotFoundError } from '@core/ApiError';
import Subject from '@database/models/Subject';
import { IClass } from '@database/models/Class';
import { SubjectContent, subjectContentDictionary } from '@database/models/SubjectGrading';
import aggregateStudentGrades from './aggregation';
import Grade from '@database/models/Grade';
import { IGradeReport } from '@database/models/GradeReport';
import { IUser } from '@database/models/User';
import { getClassNameFromId } from '../../teacher/classes/classes';
import Notification from '@database/models/Notification';
import socketServer from '@socket/index';

const SubjectTypeGradingContent = {
  [TeachingType.Lecture]: [SubjectContent.supervisedAssessment1, SubjectContent.supervisedAssessment2, SubjectContent.exam],
  [TeachingType.GuidedSession]: [SubjectContent.other],
  [TeachingType.PracticalSession]: [SubjectContent.practical],
};

// Define interfaces for the grade data structure
interface GradeItem {
  _id: string | null;
  grading: {
    type: string;
    pourcentage: number;
  };
  content: string;
  teacher: string;
  grade: number | null | "ABS" | "DISP";
  rank: number | null;
  max_grade: number | null;
  min_grade: number | null;
  class_average: number | null;
  grade_count: number;
  createdAt: Date | null;
  updatedAt: Date | null;
  [key: string]: any; // For any additional properties
}

interface SubjectGrade {
  label: string;
  coefficient: number;
  unit: string | null;
  grades: GradeItem[];
}
export const getGrades = expressAsyncHandler(async (req: AuthRequest, res: Response) => {
  try {
    const { subjectId } = req?.params;
    
    const user = req?.user;
    if (!user?.class) throw new InternalErrorResponse('User class not found');
    
    const subjectExists = await Subject.findOne({ _id: subjectId, deletedAt: null }).populate('grading');
    if (!subjectExists) throw new NotFoundError('Invalid subject ID.');
    
    // Check if teaching exists but don't throw error if not
    const teachingExists = await Teaching.exists({ subject: subjectId, deletedAt: null });
    
    const classId = (user?.class as IClass)?._id.toString();
    
    // Get aggregated grades
    const grades = await aggregateStudentGrades({ subjectId, classId, userCin: user?.cin });
    
    // Process grades to ensure null values are properly handled
    const processedGrades = grades.map((subject: SubjectGrade) => {
      return {
        ...subject,
        unit: subject.unit || null,
        grades: subject.grades.map((grade: GradeItem) => {
          // Make a deep copy to avoid modifying the original object
          const processedGrade = { ...grade };
          
          // Set default values for all potentially undefined fields
          processedGrade._id = grade._id || null;
          
          // Ensure teacher name is a string and not null/undefined
          // This is critical for frontend display
          processedGrade.teacher = grade.teacher || 'Non assigné';
          
          processedGrade.content = grade.content || 'unknown';
          processedGrade.grading = grade.grading || { type: 'unknown', pourcentage: 0 };
          
          // Handle numeric properties
          if (grade.grade_count !== undefined) {
            processedGrade.grade_count = grade.grade_count;
          }
          
          if (grade.max_grade !== undefined) {
            processedGrade.max_grade = grade.max_grade;
          }
          
          if (grade.min_grade !== undefined) {
            processedGrade.min_grade = grade.min_grade;
          }
          
          if (grade.class_average !== undefined) {
            processedGrade.class_average = grade.class_average;
          }
          
          if (grade.grade !== undefined) {
            processedGrade.grade = grade.grade;
          }
          
          if (grade.rank !== undefined) {
            processedGrade.rank = grade.rank;
          }
          
          processedGrade.createdAt = grade.createdAt || null;
          processedGrade.updatedAt = grade.updatedAt || null;
          
          return processedGrade;
        })
      };
    });
    
    // Log the response before sending it (for debugging)
    console.log('Sending response:', {
      subjectName: subjectExists.label,
      gradesLength: processedGrades.length,
      firstGradeItem: processedGrades.length > 0 ? 
        { ...processedGrades[0], grades: processedGrades[0].grades.slice(0, 1) } : null
    });
    
    // Return the processed grades
    new SuccessResponse('Student subject grades retrieved successfully.', processedGrades).send(res);
  } catch (error) {
    console.error('Error fetching grades:', error);
    throw error;
  }
});

export const flagGrade = expressAsyncHandler(async (req: AuthRequest, res: Response) => {
  const { gradeId } = req?.params;
  
  const user = req?.user;
  if (!user?.class) throw new InternalErrorResponse('User class not found');
  
  // Populate avec toutes les relations nécessaires, y compris subject
  const grade = await Grade.findOne({ _id: gradeId, deletedAt: null }).populate({
    path: 'report',
    populate: { 
      path: 'teaching', 
      populate: [
        { path: 'teacher' },
        { path: 'subject', select: 'label' } // Ajouter la matière
      ]
    },
  });
  
  if (!grade) throw new NotFoundError('No grade found with that ID.');
  
  const classId = (user?.class as IClass)?._id.toString();
  
  const teacherId = (((grade?.report as IGradeReport)?.teaching as ITeaching)?.teacher as IUser)?._id;
  
  // Récupérer le nom de la matière
  const subjectName = (((grade?.report as IGradeReport)?.teaching as ITeaching)?.subject as any)?.label || 'matière inconnue';
  
  if (teacherId) {
    try {
      const className = await getClassNameFromId(classId as string);
      
      // Créer une notification pour l'enseignant avec le nom de la matière
      const newNotification = new Notification({
        source: user?.id,
        target: teacherId,
        message: `${user?.surname} ${user?.name} a réclamé une erreur dans sa note de ${
          subjectContentDictionary[(grade.report as IGradeReport).type as SubjectContent] || 'évaluation'
        } en ${subjectName}. Veuillez la vérifier pour la classe ${className || 'inconnue'}.`,
      });
      
      await newNotification.save();
      
      // Populate source information for the notification
      await newNotification.populate('source', 'name surname');
      
      // Send notification via socket
      socketServer.to(`user_${teacherId}`).emit('notification', newNotification);
    } catch (notifyError) {
      console.error('Error sending notification:', notifyError);
      // Continue with the response even if notification fails
    }
  }
  
  new SuccessResponse('Grade has been successfully flagged.').send(res);
});