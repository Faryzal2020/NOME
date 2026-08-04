/**
 * Relationship Graph Component - D3.js visualization of objectives and outcomes
 */
class RelationshipGraph {
    constructor() {
        this.svg = null;
        this.simulation = null;
        this.nodes = [];
        this.links = [];
        this.selectedNode = null;
    }

    async initialize() {
        await this.loadData();
        this.setupGraph();
        this.renderGraph();
        this.setupControls();
    }

    async loadData() {
        try {
            // Fetch objectives and outcomes
            const [objResponse, outResponse] = await Promise.all([
                api.getObjectives(),
                api.getOutcomes()
            ]);

            const objectives = objResponse.objectives;
            const outcomes = outResponse.outcomes;

            // Check which outcomes are orphaned (no incoming links)
            const orphanedOutcomeIds = new Set();

            // First pass: collect all outcomes that are targets of links
            const linkedOutcomeIds = new Set();
            objectives.forEach(obj => {
                if (obj.Outcomes && obj.Outcomes.length > 0) {
                    obj.Outcomes.forEach(outcomeId => linkedOutcomeIds.add(outcomeId));
                }
            });

            // Build nodes
            this.nodes = [
                ...objectives.map(obj => ({
                    id: obj.UniqueName,
                    label: obj.DisplayName || obj.UniqueName,
                    uniqueName: obj.UniqueName,
                    type: 'objective',
                    data: obj,
                    targetCount: obj.Data ? obj.Data.length : 0,
                    outcomeCount: obj.Outcomes ? obj.Outcomes.length : 0,
                    isOrphaned: false
                })),
                ...outcomes.map(out => {
                    const isOrphaned = !linkedOutcomeIds.has(out.UniqueName);
                    if (isOrphaned) orphanedOutcomeIds.add(out.UniqueName);
                    return {
                        id: out.UniqueName,
                        label: out.DisplayName || out.UniqueName,
                        uniqueName: out.UniqueName,
                        type: 'outcome',
                        data: out,
                        typeName: out.TypeName,
                        isOrphaned: isOrphaned
                    };
                })
            ];

            // Build links
            this.links = [];

            // Objective -> Outcome links
            objectives.forEach(obj => {
                if (obj.Outcomes && obj.Outcomes.length > 0) {
                    obj.Outcomes.forEach(outcomeId => {
                        this.links.push({
                            source: obj.UniqueName,
                            target: outcomeId,
                            type: 'triggers'
                        });
                    });
                }
            });

            // Outcome -> Objective links (for StartObjective type)
            outcomes.forEach(out => {
                if (out.Type === 1 && out.Data) { // StartObjective
                    out.Data.forEach(entry => {
                        if (entry.StringValue) {
                            this.links.push({
                                source: out.UniqueName,
                                target: entry.StringValue,
                                type: 'starts'
                            });
                        }
                    });
                }
            });

            // Calculate statistics
            this.stats = {
                totalObjectives: objectives.length,
                totalOutcomes: outcomes.length,
                totalLinks: this.links.length,
                orphanedOutcomes: outcomes.filter(out => {
                    return !this.links.some(link => link.target === out.UniqueName);
                }).length,
                entryPoints: objectives.filter(obj => {
                    return !this.links.some(link => link.target === obj.UniqueName && link.type === 'starts');
                }).length
            };

        } catch (err) {
            console.error('Failed to load graph data:', err);
            showNotification('Failed to load relationship data', 'error');
        }
    }

    setupGraph() {
        const container = document.getElementById('relationship-graph');
        container.innerHTML = '';

        const width = container.clientWidth;
        const height = container.clientHeight;

        // Create SVG
        this.svg = d3.select('#relationship-graph')
            .append('svg')
            .attr('width', width)
            .attr('height', height)
            .call(d3.zoom()
                .scaleExtent([0.1, 4])
                .on('zoom', (event) => {
                    g.attr('transform', event.transform);
                }));

        // Add container group for zoom/pan
        const g = this.svg.append('g');

        // Add arrow markers for directed edges
        g.append('defs').selectAll('marker')
            .data(['triggers', 'starts', 'highlight'])
            .join('marker')
            .attr('id', d => `arrow-${d}`)
            .attr('viewBox', '0 -5 10 10')
            .attr('refX', 20)
            .attr('refY', 0)
            .attr('markerWidth', 6)
            .attr('markerHeight', 6)
            .attr('orient', 'auto')
            .append('path')
            .attr('fill', d => {
                if (d === 'triggers') return '#666';
                if (d === 'starts') return '#888';
                if (d === 'highlight') return '#ffa500';
            })
            .attr('d', 'M0,-5L10,0L0,5');

        // Create force simulation
        this.simulation = d3.forceSimulation(this.nodes)
            .force('link', d3.forceLink(this.links)
                .id(d => d.id)
                .distance(100))
            .force('charge', d3.forceManyBody().strength(-300))
            .force('center', d3.forceCenter(width / 2, height / 2))
            .force('collision', d3.forceCollide().radius(40));

        this.gContainer = g;
    }

    renderGraph() {
        const g = this.gContainer;

        // Render links
        const link = g.append('g')
            .attr('class', 'links')
            .selectAll('line')
            .data(this.links)
            .join('line')
            .attr('stroke', d => d.type === 'starts' ? '#888' : '#666')
            .attr('stroke-width', 2)
            .attr('stroke-opacity', 0.6)
            .attr('marker-end', d => `url(#arrow-${d.type})`);

        // Render nodes
        const node = g.append('g')
            .attr('class', 'nodes')
            .selectAll('g')
            .data(this.nodes)
            .join('g')
            .attr('class', 'node')
            .call(this.drag(this.simulation));

        // Add circles for nodes - orphaned outcomes have orange outline
        node.append('circle')
            .attr('r', d => d.type === 'objective' ? 15 : 12)
            .attr('fill', d => {
                if (d.type === 'objective') return '#4caf50'; // Green for objectives
                return '#2196f3'; // Blue for outcomes
            })
            .attr('stroke', d => {
                if (d.isOrphaned) return '#ff9800'; // Orange for orphaned
                return '#fff';
            })
            .attr('stroke-width', d => d.isOrphaned ? 3 : 2);

        // Add labels - DisplayName first line
        node.append('text')
            .attr('class', 'node-label-display')
            .text(d => d.label)
            .attr('x', 20)
            .attr('y', 0)
            .attr('font-size', '11px')
            .attr('fill', '#ccc');

        // Add UniqueName as second line if different from label
        node.append('text')
            .attr('class', 'node-label-unique')
            .text(d => d.uniqueName !== d.label ? d.uniqueName : '')
            .attr('x', 20)
            .attr('y', 14)
            .attr('font-size', '9px')
            .attr('fill', '#888');

        // Add hover tooltip
        node.append('title')
            .text(d => {
                if (d.type === 'objective') {
                    return `${d.label}\nType: Objective\nTargets: ${d.targetCount}\nOutcomes: ${d.outcomeCount}`;
                } else {
                    return `${d.label}\nType: ${d.typeName}`;
                }
            });

        // Add click handlers
        node.on('click', (event, d) => {
            event.stopPropagation();
            this.highlightNode(d, node, link);
        });

        // Double-click to open editor
        node.on('dblclick', (event, d) => {
            event.stopPropagation();
            if (d.type === 'objective') {
                objectiveEditor.showEditor(d.data);
                switchTab('objectives');
            } else {
                outcomeEditor.showEditor(d.data);
                switchTab('outcomes');
            }
        });

        // Click on background to deselect
        this.svg.on('click', () => {
            this.clearHighlight(node, link);
        });

        // Update positions on simulation tick
        this.simulation.on('tick', () => {
            link
                .attr('x1', d => d.source.x)
                .attr('y1', d => d.source.y)
                .attr('x2', d => d.target.x)
                .attr('y2', d => d.target.y);

            node.attr('transform', d => `translate(${d.x},${d.y})`);
        });

        // Store references
        this.nodeSelection = node;
        this.linkSelection = link;
    }

    highlightNode(d, nodeSelection, linkSelection) {
        this.selectedNode = d;

        // Get connected node IDs
        const connectedIds = new Set([d.id]);
        this.links.forEach(link => {
            if (link.source.id === d.id) connectedIds.add(link.target.id);
            if (link.target.id === d.id) connectedIds.add(link.source.id);
        });

        // Fade non-connected nodes
        nodeSelection.selectAll('circle')
            .attr('opacity', n => connectedIds.has(n.id) ? 1 : 0.2);

        nodeSelection.selectAll('text')
            .attr('opacity', n => connectedIds.has(n.id) ? 1 : 0.2);

        // Highlight connected links
        linkSelection
            .attr('stroke-opacity', l => {
                if (l.source.id === d.id || l.target.id === d.id) return 1;
                return 0.1;
            })
            .attr('stroke-width', l => {
                if (l.source.id === d.id || l.target.id === d.id) return 3;
                return 2;
            })
            .attr('stroke', l => {
                if (l.source.id === d.id || l.target.id === d.id) return '#ffa500';
                return l.type === 'starts' ? '#888' : '#666';
            })
            .attr('marker-end', l => {
                if (l.source.id === d.id || l.target.id === d.id) return 'url(#arrow-highlight)';
                return `url(#arrow-${l.type})`;
            });

        // Update info panel
        this.updateInfoPanel(d);
    }

    clearHighlight(nodeSelection, linkSelection) {
        this.selectedNode = null;

        nodeSelection.selectAll('circle').attr('opacity', 1);
        nodeSelection.selectAll('text').attr('opacity', 1);

        linkSelection
            .attr('stroke-opacity', 0.6)
            .attr('stroke-width', 2)
            .attr('stroke', l => l.type === 'starts' ? '#888' : '#666')
            .attr('marker-end', l => `url(#arrow-${l.type})`);

        this.updateInfoPanel(null);
    }

    updateInfoPanel(node) {
        const panel = document.getElementById('graph-info-panel');
        if (!node) {
            panel.innerHTML = `
        <div class="font-bold mb-2">Graph Statistics</div>
        <div class="text-sm space-y-1">
          <div>Objectives: ${this.stats.totalObjectives}</div>
          <div>Outcomes: ${this.stats.totalOutcomes}</div>
          <div>Connections: ${this.stats.totalLinks}</div>
          <div>Entry Points: ${this.stats.entryPoints}</div>
          <div class="text-orange-400">Orphaned Outcomes: ${this.stats.orphanedOutcomes}</div>
        </div>
      `;
        } else {
            const incoming = this.links.filter(l => l.target.id === node.id).length;
            const outgoing = this.links.filter(l => l.source.id === node.id).length;

            panel.innerHTML = `
        <div class="font-bold mb-2">${node.label}</div>
        <div class="text-sm space-y-1">
          <div>Type: ${node.type === 'objective' ? 'Objective' : node.typeName}</div>
          ${node.type === 'objective' ? `<div>Targets: ${node.targetCount}</div>` : ''}
          <div>Incoming: ${incoming}</div>
          <div>Outgoing: ${outgoing}</div>
          <div class="text-text-secondary mt-2">Double-click to edit</div>
        </div>
      `;
        }
    }

    setupControls() {
        const searchInput = document.getElementById('graph-search');
        if (searchInput) {
            searchInput.addEventListener('input', (e) => {
                const query = e.target.value.toLowerCase();
                if (!query) {
                    this.clearHighlight(this.nodeSelection, this.linkSelection);
                    return;
                }

                const found = this.nodes.find(n =>
                    n.label.toLowerCase().includes(query) ||
                    n.id.toLowerCase().includes(query)
                );

                if (found) {
                    this.highlightNode(found, this.nodeSelection, this.linkSelection);
                }
            });
        }

        // Toggle orphaned outcomes
        const toggleOrphaned = document.getElementById('graph-toggle-orphaned');
        if (toggleOrphaned) {
            toggleOrphaned.addEventListener('change', (e) => {
                const showOrphaned = e.target.checked;
                const orphanedIds = new Set();

                this.nodes.forEach(node => {
                    if (node.type === 'outcome') {
                        const hasIncoming = this.links.some(link => link.target === node.id);
                        if (!hasIncoming) orphanedIds.add(node.id);
                    }
                });

                this.nodeSelection
                    .style('display', n => {
                        if (!showOrphaned && orphanedIds.has(n.id)) return 'none';
                        return 'block';
                    });
            });
        }

        // Initialize info panel
        this.updateInfoPanel(null);
    }

    drag(simulation) {
        function dragstarted(event) {
            if (!event.active) simulation.alphaTarget(0.3).restart();
            event.subject.fx = event.subject.x;
            event.subject.fy = event.subject.y;
        }

        function dragged(event) {
            event.subject.fx = event.x;
            event.subject.fy = event.y;
        }

        function dragended(event) {
            if (!event.active) simulation.alphaTarget(0);
            event.subject.fx = null;
            event.subject.fy = null;
        }

        return d3.drag()
            .on('start', dragstarted)
            .on('drag', dragged)
            .on('end', dragended);
    }

    async refresh() {
        await this.loadData();
        this.setupGraph();
        this.renderGraph();
    }
}

// Create global instance
window.relationshipGraph = new RelationshipGraph();
