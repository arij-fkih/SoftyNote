import Subject from '@database/models/Subject';
import { ObjectId } from 'mongodb';

// Fix 1: Export the function directly 
export const aggregateStudentGrades = async ({ subjectId, classId, userCin }: { subjectId: string; classId: string; userCin: string }) => {
  try {
    console.log(`Processing request with: subjectId=${subjectId}, classId=${classId}, userCin=${userCin}`);
    
    // Validate ObjectId parameters
    if (!ObjectId.isValid(subjectId) || !ObjectId.isValid(classId)) {
      console.error('Invalid ObjectId provided:', { subjectId, classId });
      return [{
        label: "Invalid parameters",
        coefficient: 1,
        unit: null,
        grades: []
      }];
    }

    // Validate student CIN (should be 8 characters based on your schema)
    if (!userCin || typeof userCin !== 'string' || userCin.length !== 8) {
      console.error('Invalid student CIN:', userCin);
      return [{
        label: "Invalid student identifier",
        coefficient: 1,
        unit: null,
        grades: []
      }];
    }

    const result = await Subject.aggregate([
      {
        $match: {
          _id: new ObjectId(subjectId),
          deletedAt: null,
        },
      },
      {
        $lookup: {
          from: 'subject_grading',
          localField: 'grading',
          foreignField: '_id',
          as: 'grading',
        },
      },
      {
        $unwind: {
          path: '$grading',
          preserveNullAndEmptyArrays: true,
        },
      },
      // Map content fields (lecture, guidedSession, practicalSession)
      // The original code was checking for boolean fields directly on the subject
      {
        $addFields: {
          contentTypes: {
            $map: {
              input: {
                $filter: {
                  input: [
                    { name: 'cours', value: { $ifNull: ['$lecture', false] } },
                    { name: 'Travaux Dirigés', value: { $ifNull: ['$guidedSession', false] } },
                    { name: 'Travaux Pratiques', value: { $ifNull: ['$practicalSession', false] } }
                  ],
                  as: 'item',
                  cond: '$$item.value'
                }
              },
              as: 'item',
              in: '$$item.name'
            }
          }
        }
      },
      {
        $unwind: {
          path: '$contentTypes',
          preserveNullAndEmptyArrays: true,
        },
      },
      // Map teaching types to match the enum values in the Teaching model
      {
        $addFields: {
          teachingType: {
            $switch: {
              branches: [
                { case: { $eq: ['$contentTypes', 'cours'] }, then: 'cours' },
                { case: { $eq: ['$contentTypes', 'Travaux Dirigés'] }, then: 'Travaux dirigés' },
                { case: { $eq: ['$contentTypes', 'Travaux Pratiques'] }, then: 'Travaux pratiques' }
              ],
              default: 'unknown'
            }
          }
        }
      },
      {
        $addFields: {
          gradingConfig: {
            $cond: {
              if: {
                $eq: ['$contentTypes', 'cours'],
              },
              then: {
                $filter: {
                  input: {
                    $objectToArray: '$grading',
                  },
                  as: 'item',
                  cond: {
                    $and: [
                      {
                        $in: ['$$item.k', ['supervisedAssessment1', 'supervisedAssessment2', 'exam']],
                      },
                      {
                        $ne: ['$$item.v', null],
                      },
                    ],
                  },
                },
              },
              else: {
                $cond: {
                  if: {
                    $eq: ['$contentTypes', 'Travaux Dirigés'],
                  },
                  then: {
                    $filter: {
                      input: {
                        $objectToArray: '$grading',
                      },
                      as: 'item',
                      cond: {
                        $and: [
                          {
                            $in: ['$$item.k', ['other']],
                          },
                          {
                            $ne: ['$$item.v', null],
                          },
                        ],
                      },
                    },
                  },
                  else: {
                    $cond: {
                      if: {
                        $eq: ['$contentTypes', 'Travaux Pratiques'],
                      },
                      then: {
                        $filter: {
                          input: {
                            $objectToArray: '$grading',
                          },
                          as: 'item',
                          cond: {
                            $and: [
                              {
                                $in: ['$$item.k', ['practical']],
                              },
                              {
                                $ne: ['$$item.v', null],
                              },
                            ],
                          },
                        },
                      },
                      else: [],
                    },
                  },
                },
              },
            },
          },
        },
      },
      {
        $set: {
          gradingConfig: {
            $map: {
              input: '$gradingConfig',
              as: 'item',
              in: {
                type: '$$item.k',
                pourcentage: '$$item.v',
              },
            },
          },
        },
      },
      {
        $unwind: {
          path: '$gradingConfig',
          preserveNullAndEmptyArrays: true,
        },
      },
      {
        $project: {
          _id: 1,
          label: 1,
          coefficient: 1,
          gradingConfig: 1,
          contentTypes: 1,
          teachingType: 1,
          unit: 1,
        },
      },
      // Lookup teaching - use the correct teaching type from your model
      {
        $lookup: {
          from: 'teaching',  // Collection name is 'teaching' as specified in your model
          let: {
            subjectId: '$_id',
            teachingType: '$teachingType',
          },
          pipeline: [
            {
              $match: {
                $expr: {
                  $and: [
                    { $eq: ['$class', new ObjectId(classId)] },
                    { $eq: ['$subject', '$$subjectId'] },
                    { $eq: ['$deletedAt', null] },
                    { $eq: ['$type', '$$teachingType'] },
                  ],
                },
              },
            },
          ],
          as: 'teaching',
        },
      },
      {
        $unwind: {
          path: '$teaching',
          preserveNullAndEmptyArrays: true,
        },
      },
      {
        $set: {
          teachingId: { $ifNull: ['$teaching._id', null] },
          teacher: { $ifNull: ['$teaching.teacher', null] },
          subject: '$_id',
        },
      },
      // Lookup grade reports
      {
        $lookup: {
          from: 'grade_reports',
          let: {
            teachingId: '$teachingId',
            reportType: '$gradingConfig.type',
          },
          pipeline: [
            {
              $match: {
                $expr: {
                  $and: [
                    { $ne: ['$$teachingId', null] }, 
                    { $eq: ['$teaching', '$$teachingId'] },
                    { $eq: ['$deletedAt', null] },
                    { $eq: ['$type', '$$reportType'] },
                  ],
                },
              },
            },
          ],
          as: 'report',
        },
      },
      {
        $set: {
          reportId: { $ifNull: [{ $arrayElemAt: ['$report._id', 0] }, null] },
        },
      },
      // Lookup grades - here's the important fix for student ID matching
      {
        $lookup: {
          from: 'grades',
          let: {
            reportId: '$reportId',
          },
          pipeline: [
            {
              $match: {
                $expr: {
                  $and: [
                    { $ne: ['$$reportId', null] }, 
                    { $eq: ['$report', '$$reportId'] },
                    { $eq: ['$deletedAt', null] },
                  ],
                },
              },
            },
          ],
          as: 'grades',
        },
      },
      {
        $addFields: {
          grade_count: {
            $size: { $ifNull: ['$grades', []] }, 
          },
        },
      },
      // Process grades - make sure to handle mixed value types (number or string)
      {
        $set: {
          grades: {
            $cond: {
              if: { $ne: [{ $size: { $ifNull: ['$grades', []] } }, 0] },
              then: {
                $map: {
                  input: '$grades',
                  as: 'grade',
                  in: {
                    student: '$$grade.student', // This is a string CIN, not an ObjectId
                    value: '$$grade.value',     // This can be number, 'ABS', or 'DISP'
                    createdAt: '$$grade.createdAt',
                    updatedAt: '$$grade.updatedAt',
                    _id: '$$grade._id',
                    isNumeric: {
                      $cond: {
                        if: { $isNumber: '$$grade.value' },
                        then: 1,
                        else: 0,
                      },
                    },
                  },
                },
              },
              else: [],
            },
          },
        },
      },
      // Sort grades
      {
        $set: {
          grades: {
            $cond: {
              if: { $gt: [{ $size: '$grades' }, 0] },
              then: {
                $sortArray: {
                  input: '$grades',
                  sortBy: {
                    isNumeric: -1,
                    value: -1,
                    createdAt: 1,
                  },
                },
              },
              else: [],
            },
          },
        },
      },
      // Add index positions
      {
        $addFields: {
          grades: {
            $cond: {
              if: { $gt: [{ $size: '$grades' }, 0] },
              then: {
                $map: {
                  input: { $range: [0, { $size: '$grades' }] },
                  as: 'index',
                  in: {
                    $mergeObjects: [
                      { $arrayElemAt: ['$grades', '$$index'] },
                      { index: { $add: ['$$index', 1] } },
                    ],
                  },
                },
              },
              else: [],
            },
          },
        },
      },
      // IMPORTANT: Find the student's grade with string comparison (not ObjectId)
      {
        $addFields: {
          studentGrade: {
            $cond: {
              if: { $gt: [{ $size: '$grades' }, 0] },
              then: {
                $filter: {
                  input: '$grades',
                  as: 'grade',
                  cond: {
                    $and: [
                      // Direct string comparison
                      { $eq: ['$$grade.student', userCin] },
                      { $ne: ['$$grade.value', null] },
                      { $ne: ['$$grade.index', null] },
                    ],
                  },
                },
              },
              else: [],
            },
          },
        },
      },
      {
        $unwind: {
          path: '$studentGrade',
          preserveNullAndEmptyArrays: true,
        },
      },
      {
        $set: {
          rank: { $ifNull: ['$studentGrade.index', null] },
          createdAt: { $ifNull: ['$studentGrade.createdAt', null] },
          updatedAt: { $ifNull: ['$studentGrade.updatedAt', null] },
          grade: { $ifNull: ['$studentGrade.value', null] },
          gradeId: { $ifNull: ['$studentGrade._id', null] },
        },
      },
      // Filter valid grades for statistics
      {
        $addFields: {
          valid_grades: {
            $cond: {
              if: { $gt: [{ $size: { $ifNull: ['$grades', []] } }, 0] },
              then: {
                $filter: {
                  input: '$grades',
                  as: 'grade',
                  cond: {
                    $and: [
                      { $ne: ['$$grade.value', null] },
                      {
                        $or: [
                          { $not: { $isNumber: '$$grade.value' } },
                          {
                            $and: [
                              { $isNumber: '$$grade.value' },
                              { $gte: ['$$grade.value', 0] },
                              { $lte: ['$$grade.value', 20] },
                            ],
                          },
                        ],
                      },
                    ],
                  },
                },
              },
              else: [],
            },
          },
        },
      },
      // Calculate statistics only for numeric grades
      {
        $addFields: {
          numeric_grades: {
            $filter: {
              input: { $ifNull: ['$valid_grades', []] },
              as: 'grade',
              cond: { $isNumber: '$$grade.value' },
            },
          },
        },
      },
      {
        $addFields: {
          max_grade: {
            $cond: {
              if: { $gt: [{ $size: '$numeric_grades' }, 0] },
              then: { $max: '$numeric_grades.value' },
              else: null,
            },
          },
          min_grade: {
            $cond: {
              if: { $gt: [{ $size: '$numeric_grades' }, 0] },
              then: { $min: '$numeric_grades.value' },
              else: null,
            },
          },
          class_average: {
            $cond: {
              if: { $gt: [{ $size: '$numeric_grades' }, 0] },
              then: { $avg: '$numeric_grades.value' },
              else: null,
            },
          },
        },
      },
      {
        $unset: ['grades', 'valid_grades', 'numeric_grades', 'studentGrade'],
      },
      // Lookup unit
      {
        $lookup: {
          from: 'units',
          localField: 'unit',
          foreignField: '_id',
          as: 'unit',
        },
      },
      {
        $set: {
          unit: { $ifNull: [{ $arrayElemAt: ['$unit.label', 0] }, null] },
        },
      },
      // Lookup teacher
      {
        $lookup: {
          from: 'users',
          let: { teacher_id: '$user.teacher' },
          pipeline: [
            {
              $match: {
                $expr: {
                  $and: [
                    { $ne: ['$$teacher_id', null] },
                    { $eq: ['$_id', '$$teacher_id'] },
                    { $eq: ['$deletedAt', null] },
                  ]
                }
              }
            },
            {
              $project: {
                _id: 1,
                name: 1,
                surname: 1,
              }
            }
          ],
          as: 'teacher',
        },
      },
      {
        $unwind: {
          path: '$teacher',
          preserveNullAndEmptyArrays: true,
        },
      },
      // Format teacher name
      {
        $set: {
          teacher: {
            $cond: {
              if: { $and: [
                { $ne: ['$teacher', null] },
                { $ne: ['$teacher.name', null] }, 
                { $ne: ['$teacher.surname', null] }
              ]},
              then: { $concat: ['$teacher.name', ' ', '$teacher.surname'] },
              else: 'Non assigné',
            },
          },
        },
      },
      // Group by subject
      {
        $group: {
          _id: {
            subject: '$subject',
            coefficient: '$coefficient',
            label: '$label',
            unit: '$unit',
          },
          grades: {
            $push: {
              _id: '$gradeId',
              grading: '$gradingConfig',
              content: '$contentTypes',
              teacher: '$teacher',
              grade_count: '$grade_count',
              max_grade: '$max_grade',
              min_grade: '$min_grade',
              class_average: '$class_average',
              grade: '$grade',
              rank: '$rank',
              createdAt: '$createdAt',
              updatedAt: '$updatedAt',
            },
          },
        },
      },
      // Final projection
      {
        $project: {
          coefficient: { $ifNull: ['$_id.coefficient', 1] },
          label: { $ifNull: ['$_id.label', 'Sans nom'] },
          unit: { $ifNull: ['$_id.unit', null] },
          grades: {
            $map: {
              input: '$grades',
              as: 'grade',
              in: {
                _id: '$$grade._id',
                grading: '$$grade.grading',
                content: '$$grade.content',
                teacher: '$$grade.teacher',
                grade_count: {
                  $cond: {
                    if: {
                      $and: [
                        { $ne: ['$$grade.grade_count', null] },
                        { $ne: ['$$grade.grade_count', 0] },
                      ],
                    },
                    then: '$$grade.grade_count',
                    else: '$$REMOVE',
                  },
                },
                max_grade: {
                  $cond: {
                    if: { $ne: ['$$grade.max_grade', null] },
                    then: '$$grade.max_grade',
                    else: '$$REMOVE',
                  },
                },
                min_grade: {
                  $cond: {
                    if: { $ne: ['$$grade.min_grade', null] },
                    then: '$$grade.min_grade',
                    else: '$$REMOVE',
                  },
                },
                class_average: {
                  $cond: {
                    if: { $ne: ['$$grade.class_average', null] },
                    then: '$$grade.class_average',
                    else: '$$REMOVE',
                  },
                },
                grade: {
                  $cond: {
                    if: { $ne: ['$$grade.grade', null] },
                    then: '$$grade.grade',
                    else: '$$REMOVE',
                  },
                },
                rank: {
                  $cond: {
                    if: { $ne: ['$$grade.rank', null] },
                    then: '$$grade.rank',
                    else: '$$REMOVE',
                  },
                },
                createdAt: '$$grade.createdAt',
                updatedAt: '$$grade.updatedAt',
              },
            },
          },
          _id: 0,
        },
      },
    ]);

    console.log('Aggregation result:', JSON.stringify(result, null, 2));
    
    if (!result || result.length === 0) {
      return [{
        label: "No data available",
        coefficient: 1,
        unit: null,
        grades: []
      }];
    }
    
    return result;
  } catch (error) {
    console.error('Error in aggregateStudentGrades:', error);
    return [{
      label: "Error retrieving data",
      coefficient: 1,
      unit: null,
      grades: []
    }];
  }
};

// Fix 2: Add a default export
export default aggregateStudentGrades;