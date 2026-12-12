'use strict';

function openTickets(tickets) {
  return tickets.filter(ticket => ticket.status === 'open');
}

function ticketsForOwner(tickets, ownerId) {
  const listOfCurrentlyOpenTickets = openTickets(tickets);
  return listOfCurrentlyOpenTickets.filter(ticket => ticket.ownerId === ownerId);
}

module.exports = { openTickets, ticketsForOwner };
