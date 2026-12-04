// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "forge-std/Test.sol";
import "../src/Warranty.sol";

contract WarrantyTest is Test {
    Warranty w;
    address arbiter = address(0xA2B);
    address client = address(0xC1);
    address agent = address(0xA9E47);
    address challenger = address(0xCA11);
    bytes32 id = keccak256("fix-42");
    bytes32 receipt = keccak256("receipt");

    function setUp() public {
        w = new Warranty(arbiter, 10 minutes, 1 hours, 1 ether);
        vm.deal(client, 10 ether);
        vm.deal(agent, 10 ether);
        vm.deal(challenger, 10 ether);
        vm.prank(client);
        w.post{value: 5 ether}(id, agent, keccak256("issue"), uint64(block.timestamp + 1 days), 3 ether);
    }

    function accepted() internal {
        vm.prank(agent);
        w.accept{value: 3 ether}(id);
    }

    function claimed() internal {
        accepted();
        vm.prank(agent);
        w.claim(id, receipt);
    }

    function challenged() internal {
        claimed();
        vm.prank(challenger);
        w.challenge{value: 1 ether}(id, keccak256("heldout test fails"));
    }

    function test_unchallenged_claim_pays_the_agent_and_returns_its_stake() public {
        claimed();
        vm.warp(block.timestamp + 11 minutes);
        w.finalize(id);
        assertEq(agent.balance, 10 ether - 3 ether + 8 ether); // paid 5, stake 3 back
    }

    function test_cannot_finalize_while_the_window_is_open() public {
        claimed();
        vm.expectRevert(abi.encodeWithSelector(Warranty.Bad.selector, "window still open"));
        w.finalize(id);
    }

    function test_a_lie_is_slashed_and_split() public {
        challenged();
        vm.prank(arbiter);
        w.rule(id, true);
        assertEq(client.balance, 10 ether - 5 ether + 5 ether + 1.5 ether); // payment back plus half the stake
        assertEq(challenger.balance, 10 ether + 1.5 ether); // bond back plus half the stake
        assertEq(agent.balance, 10 ether - 3 ether); // lost the stake, never got paid
    }

    function test_a_wrong_challenge_loses_its_bond_to_the_agent() public {
        challenged();
        vm.prank(arbiter);
        w.rule(id, false);
        assertEq(agent.balance, 10 ether + 5 ether + 1 ether); // payment, stake back, challenger's bond
        assertEq(challenger.balance, 10 ether - 1 ether);
    }

    function test_only_the_arbiter_rules() public {
        challenged();
        vm.expectRevert(abi.encodeWithSelector(Warranty.Bad.selector, "not the arbiter"));
        w.rule(id, true);
    }

    function test_challenge_needs_a_bond_and_an_open_window() public {
        claimed();
        vm.prank(challenger);
        vm.expectRevert(abi.encodeWithSelector(Warranty.Bad.selector, "bond too low"));
        w.challenge{value: 0.1 ether}(id, bytes32(0));
        vm.warp(block.timestamp + 11 minutes);
        vm.prank(challenger);
        vm.expectRevert(abi.encodeWithSelector(Warranty.Bad.selector, "window closed"));
        w.challenge{value: 1 ether}(id, bytes32(0));
    }

    function test_only_the_named_agent_with_enough_stake_accepts() public {
        vm.prank(challenger);
        vm.expectRevert(abi.encodeWithSelector(Warranty.Bad.selector, "not the named agent"));
        w.accept{value: 3 ether}(id);
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(Warranty.Bad.selector, "stake too low"));
        w.accept{value: 1 ether}(id);
    }

    function test_agent_that_never_claims_forfeits_its_stake_to_the_client() public {
        accepted();
        vm.expectRevert(abi.encodeWithSelector(Warranty.Bad.selector, "deadline not reached"));
        w.forfeit(id);
        vm.warp(block.timestamp + 2 days);
        w.forfeit(id);
        assertEq(client.balance, 10 ether - 5 ether + 8 ether);
    }

    function test_a_silent_arbiter_returns_everyones_own_money() public {
        challenged();
        vm.expectRevert(abi.encodeWithSelector(Warranty.Bad.selector, "arbiter still has time"));
        w.timeout(id);
        vm.warp(block.timestamp + 2 hours);
        w.timeout(id);
        assertEq(challenger.balance, 10 ether);
        assertEq(agent.balance, 10 ether + 5 ether); // paid, as the claim was never disproved
    }

    function test_nothing_settles_twice() public {
        claimed();
        vm.warp(block.timestamp + 11 minutes);
        w.finalize(id);
        vm.expectRevert(abi.encodeWithSelector(Warranty.Bad.selector, "nothing to finalize"));
        w.finalize(id);
    }
}
