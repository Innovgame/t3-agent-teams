'use strict';

function serialize(project) {
  return {
    project_id: project.id,
    period: project.period,
    totalCents: project.totalCents,
  };
}

module.exports = { serialize };
